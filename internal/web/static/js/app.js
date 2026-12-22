const state = {
  user: null,
  reminders: [],
  filter: 'all',
  search: '',
  listFilter: '',
  searchFocus: false,
  // Session-scoped unlock state for hidden reminders: ids revealed via the
  // privacy password and their full payloads. Cleared by a page reload.
  revealed: new Set(),
  revealedData: new Map(),
};
let overdueReviewSession = null;

document.addEventListener('click', (event) => {
  const sort = document.getElementById('rem-sort');
  if (sort?.open && !sort.contains(event.target)) sort.open = false;
  const picker = document.querySelector('.vacation-picker');
  if (picker && !event.composedPath().includes(picker)) {
    const popup = picker.querySelector('.vacation-popover');
    if (popup && !popup.hidden) {
      popup.hidden = true;
      picker.querySelector('.vacation-trigger').setAttribute('aria-expanded', 'false');
    }
  }
});

function allRoutes() {
  return {
    '/today': renderToday,
    '/reminders': renderReminders,
    '/reminders/new': renderNewReminderPage,
    '/review-overdue': renderOverdueReview,
    '/settings': renderSettings,
    '/settings/vacation': renderVacationSettings,
    '/settings/notifications': renderNotificationSettings,
    '/settings/privacy': renderPrivacySettings,
    // The old duplicate wording page now lands on the single wording screen.
    '/settings/templates': () => renderMessageWording(),
    '/admin': renderAdmin,
    ...(window.DR_FEATURE_ROUTES || {}),
  };
}

function isAdmin() {
  return state.user?.role === 'admin';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

async function boot() {
  const hash = location.hash.replace('#', '') || '/today';
  if (hash === '/login' || hash === '/signup') {
    renderAuth(hash === '/signup');
    return;
  }
  try {
    state.user = await API.get('/api/me');
    await renderApp(hash);
  } catch {
    location.hash = '#/login';
    renderAuth(false);
  }
}

window.addEventListener('hashchange', () => {
  const hash = location.hash.replace('#', '') || '/today';
  if (!state.user && hash !== '/login' && hash !== '/signup') {
    renderAuth(false);
    return;
  }
  if (state.user) renderApp(hash);
  else renderAuth(hash === '/signup');
});

function renderAuth(signup) {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card card">
        <div class="auth-hero">
          <div class="brand"><img class="brand-logo" src="static/icons/logo.svg" alt="" aria-hidden="true"><span class="brand-name">Day Remind</span></div>
          <p>Never miss what matters.</p>
        </div>
        <form id="auth-form">
          ${signup ? `<div class="field"><label for="name">Name</label><input id="name" name="name" autocomplete="name"></div>` : ''}
          <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email"></div>
          <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" required minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}"></div>
          <button class="btn btn-primary" type="submit" style="width:100%">${signup ? 'Create account' : 'Sign in'}</button>
        </form>
        <p style="margin-top:16px;text-align:center;font-size:.9rem;color:var(--text-2)">
          ${signup ? 'Have an account?' : 'New here?'}
          <a href="#/${signup ? 'login' : 'signup'}">${signup ? 'Sign in' : 'Create account'}</a>
        </p>
        <p style="text-align:center;margin-bottom:0"><button type="button" class="icon-btn" id="theme-toggle" aria-label="Toggle theme">${actionIconSVG('moon')}</button></p>
      </div>
    </div>
  `;
  document.getElementById('theme-toggle').onclick = toggleTheme;
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      if (signup) {
        state.user = await API.post('/api/auth/signup', {
          email: fd.get('email'),
          password: fd.get('password'),
          display_name: fd.get('name') || '',
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      } else {
        state.user = await API.post('/api/auth/login', {
          email: fd.get('email'),
          password: fd.get('password'),
        });
      }
      location.hash = '#/today';
      renderApp('/today');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

function showKeyboardShortcutsDrawer() {
  openDrawer('Keyboard shortcuts', `
    <dl class="detail-list">
      <dt><kbd>N</kbd></dt><dd>New reminder (full page)</dd>
      <dt><kbd>I</kbd></dt><dd>Insta reminder</dd>
      <dt><kbd>⌘K</kbd> / <kbd>/</kbd></dt><dd>Search reminders</dd>
      <dt><kbd>?</kbd></dt><dd>Show keyboard shortcuts</dd>
      <dt><kbd>Esc</kbd></dt><dd>Close drawer or menu</dd>
    </dl>
  `, '<button class="btn" type="button" data-close-drawer>Close</button>');
}

// ---------------------------------------------------------------- shell

function navCounts() {
  const rs = state.reminders || [];
  if (!rs.length) return {};
  const now = new Date();
  const todayN = rs.filter((r) => {
    if (r.status === 'done' || r.status === 'cancelled') return false;
    const d = new Date(effectiveDueTime(r));
    return d.toDateString() === now.toDateString() || d < now;
  }).length;
  const overdueN = rs.filter((r) => isOverdue(r)).length;
  const listsN = new Set(rs.filter((r) => r.list_id).map((r) => r.list_id)).size;
  return { today: todayN, overdue: overdueN, all: rs.length, lists: listsN };
}

function shellNavHTML(active) {
  const c = navCounts();
  const links = [
    { href: '#/today', path: '/today', label: 'Today', icon: 'sun', count: c.today, hot: c.overdue },
    { href: '#/calendar', path: '/calendar', label: 'Calendar', icon: 'calendar' },
    { href: '#/lists', path: '/lists', label: 'Lists', icon: 'list', count: c.lists },
    { href: '#/reminders', path: '/reminders', label: 'All reminders', icon: 'layers', count: c.all },
  ];
  const general = [
    ...(isAdmin() ? [{ href: '#/admin', path: '/admin', label: 'Admin', icon: 'shield' }] : []),
    { href: '#/settings', path: '/settings', label: 'Settings', icon: 'settings', match: (p) => p.startsWith('/settings') },
  ];
  const linkHTML = (l) => {
    const on = l.match ? l.match(active) : active === l.path;
    return `<a href="${l.href}" class="${on ? 'active' : ''}">${iconHTML(l.icon)}${l.label}${l.count != null ? ` <span class="nav-count${l.hot && l.hot > 0 && l.path === '/today' ? ' hot' : ''}">${l.count}</span>` : ''}</a>`;
  };
  return `
    <div class="nav-section">Menu</div>
    ${links.map(linkHTML).join('')}
    <div class="nav-section">General</div>
    ${general.map(linkHTML).join('')}`;
}

function shellHTML(active, mainHTML, crumbLabel) {
  const vacation = state.user?.notifications_paused
    ? `<div class="vacation-banner"><span>${iconHTML('bell-off')}Notifications paused${state.user.notifications_paused_until ? ' until ' + new Date(state.user.notifications_paused_until).toLocaleString() : ''}</span><button class="btn btn-sm" id="resume-vacation">Resume</button></div>`
    : '';
  const sidebarHidden = isSidebarHidden();
  const menuLabel = sidebarHidden ? 'Show menu' : 'Hide menu';
  const crumb = crumbLabel || (active === '/today' ? 'Today' : active.split('/').filter(Boolean).map((s) => s[0].toUpperCase() + s.slice(1)).join(' · '));
  const who = state.user?.display_name || state.user?.email || 'Day Remind';
  const initial = (who[0] || 'D').toUpperCase();
  return `
    <div class="layout${sidebarHidden ? ' sidebar-hidden' : ''}">
      <aside class="sidebar" aria-label="Main navigation">
        <div class="brand"><img class="brand-logo" src="static/icons/logo.svg" alt="" aria-hidden="true"><span class="brand-name">Day Remind</span></div>
        <nav class="nav">
          ${shellNavHTML(active)}
        </nav>
        <div class="sidebar-footer">
          <span class="user-chip" aria-hidden="true">${escapeHTML(initial)}</span>
          <span class="user-chip-meta"><strong>${escapeHTML(state.user?.display_name || '')}</strong><span>${escapeHTML(state.user?.email || '')}</span></span>
          <button class="icon-btn" id="theme-toggle" aria-label="Toggle theme">${actionIconSVG('moon')}</button>
          <button class="icon-btn" id="logout-btn" aria-label="Log out">${actionIconSVG('log-out')}</button>
        </div>
      </aside>
      <div class="main">
        ${vacation}
        <header class="topbar">
          <div class="topbar-start">
            <button type="button" class="icon-btn sidebar-top-toggle" data-sidebar-toggle aria-expanded="${sidebarHidden ? 'false' : 'true'}" aria-label="${menuLabel}">${actionIconSVG('menu')}</button>
            <span class="topbar-crumb">${escapeHTML(crumb)} <span>${new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span></span>
            ${isAdmin() ? '<span class="badge-admin">Admin</span>' : ''}
          </div>
          <div class="topbar-actions">
            ${active !== '/reminders' ? `<button type="button" class="topbar-search" id="topbar-search" aria-label="Search reminders" title="Search reminders">
              ${iconHTML('search')}<span class="search-label">Search reminders…</span><kbd>⌘K</kbd>
            </button>` : ''}
            ${active !== '/lists' && !active.startsWith('/settings') ? `
              ${active !== '/reminders' ? `<button type="button" class="btn btn-sm btn-with-icon topbar-insta" id="insta-reminder-top" aria-label="Insta reminder" title="Insta reminder (I)">${actionIconSVG('zap')}<span class="btn-label">Insta</span></button>` : ''}
              <button type="button" class="btn btn-primary btn-sm btn-with-icon topbar-new" id="add-reminder-top" aria-label="New reminder">${iconHTML('plus')}<span class="btn-label">New<span class="new-label-extra"> reminder</span></span></button>` : ''}
          </div>
        </header>
        <main id="main" class="page${active.startsWith('/settings/') ? ' settings-detail-page' : ''}">
          ${active.startsWith('/settings/') ? `<a class="settings-back" href="#/settings">${actionIconSVG('arrow-left')}Settings</a>` : ''}
          ${mainHTML}
        </main>
      </div>
    </div>
    <nav class="bottom-nav" aria-label="Mobile">
      <a href="#/today" class="${active === '/today' ? 'active' : ''}">${iconHTML('sun')}Today</a>
      <a href="#/calendar" class="${active === '/calendar' ? 'active' : ''}">${iconHTML('calendar')}Calendar</a>
      <a href="#/lists" class="${active === '/lists' ? 'active' : ''}">${iconHTML('list')}Lists</a>
      <a href="#/reminders" class="${active === '/reminders' ? 'active' : ''}">${iconHTML('layers')}All</a>
      <a href="#/settings" class="${active.startsWith('/settings') ? 'active' : ''}">${iconHTML('settings')}Settings</a>
    </nav>
    <button class="fab" id="fab-add" aria-label="New reminder">${actionIconSVG('plus')}</button>
  `;
}

function focusGlobalSearch() {
  if ((location.hash.replace('#', '') || '/today') !== '/reminders') {
    state.searchFocus = true;
    location.hash = '#/reminders';
    // hashchange handler re-renders; nothing else to do.
  } else {
    document.getElementById('list-search')?.focus();
    document.getElementById('list-search')?.select();
  }
}

function bindShell(active) {
  document.querySelectorAll('[data-sidebar-toggle]').forEach((btn) => {
    btn.addEventListener('click', toggleSidebarHidden);
  });
  document.querySelectorAll('.layout .nav a').forEach((link) => {
    link.addEventListener('click', () => {
      document.querySelector('.layout')?.classList.remove('sidebar-visible-mobile');
    });
  });
  setSidebarHidden(isSidebarHidden());
  document.getElementById('theme-toggle')?.addEventListener('click', toggleTheme);
  document.getElementById('topbar-search')?.addEventListener('click', focusGlobalSearch);
  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    try {
      await API.post('/api/auth/logout');
    } catch {
      // Drop the local session regardless; the cookie may already be gone.
    }
    state.user = null;
    location.hash = '#/login';
    renderAuth(false);
  });
  const _openCreate = typeof openCreateDrawerEnhanced === 'function' ? openCreateDrawerEnhanced : openCreatePage;
  document.getElementById('add-reminder-top')?.addEventListener('click', () => _openCreate());
  document.getElementById('fab-add')?.addEventListener('click', () => _openCreate());
  document.getElementById('insta-reminder-top')?.addEventListener('click', openInstaModal);
  if (window._shellKbdHandler) document.removeEventListener('keydown', window._shellKbdHandler);
  window._shellKbdHandler = (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if (document.querySelector('.drawer') || document.querySelector('.modal-backdrop')) return;
    if ((e.key === 'n' || e.key === 'N') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); _openCreate(); }
    if ((e.key === 'i' || e.key === 'I') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openInstaModal(); }
    if (e.key === '?') showKeyboardShortcutsDrawer();
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); focusGlobalSearch(); }
    if (e.key === '/' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); focusGlobalSearch(); }
  };
  document.addEventListener('keydown', window._shellKbdHandler);
  document.getElementById('resume-vacation')?.addEventListener('click', async () => {
    try {
      state.user = await API.post('/api/me/notifications/resume');
      renderApp(active);
      showToast('Notifications resumed');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function renderApp(route) {
  if (route !== '/review-overdue') overdueReviewSession = null;
  if (route === '/admin' && !isAdmin()) {
    location.hash = '#/today';
    return renderToday();
  }
  if (route.startsWith('/settings')) {
    const feature = (window.DR_FEATURE_ROUTES || {})[route];
    if (feature && route !== '/settings') {
      await feature(route);
      return;
    }
    const table = allRoutes();
    if (table[route]) {
      await table[route](route);
      return;
    }
    await renderSettings(route);
    return;
  }
  const table = allRoutes();
  const fn = table[route] || table['/today'];
  await fn(route);
}

async function loadReminders(params = '') {
  const data = await API.get('/api/reminders' + params);
  state.reminders = data.reminders || [];
  return state.reminders;
}

// ---------------------------------------------------------------- reminder actions

function snoozeUntilTomorrow9am() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

function confirmDeleteReminder(id, onConfirm) {
  const drawer = openDrawer('Delete reminder', `
    <p style="margin-top:0">This reminder will be permanently deleted.</p>
    <p style="color:var(--danger);margin-bottom:0">This action cannot be undone.</p>
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-danger" id="confirm-delete-go">Delete permanently</button>`);
  drawer.querySelector('#confirm-delete-go')?.addEventListener('click', async () => {
    try {
      await API.delete(`/api/reminders/${id}`);
      closeDrawer();
      showToast('Reminder deleted');
      await onConfirm();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ---------------------------------------------------------------- privacy password

// promptPrivacyPassword asks for the account privacy password in a drawer and
// hands the entered value to onSubmit. The drawer stays open on failure so the
// user can retry.
function promptPrivacyPassword({ title, message, submitLabel }, onSubmit) {
  const drawer = openDrawer(title, `
    ${message ? `<p style="margin-top:0">${escapeHTML(message)}</p>` : ''}
    <div class="field">
      <label for="privacy-pw"><span class="form-label-icon">${actionIconSVG('lock')}Privacy password</span></label>
      <input id="privacy-pw" type="password" autocomplete="off" required>
    </div>
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-primary" id="privacy-pw-go">${escapeHTML(submitLabel)}</button>`);
  const input = drawer.querySelector('#privacy-pw');
  input?.focus();
  const submit = drawer.querySelector('#privacy-pw-go');
  const go = async () => {
    const pw = input.value;
    if (!pw) {
      showToast('Enter the privacy password', 'error');
      return;
    }
    await onSubmit(pw);
  };
  submit?.addEventListener('click', go);
  input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

// unlockReminder reveals one hidden reminder for the current session.
function unlockReminder(id, rerender) {
  promptPrivacyPassword({
    title: 'Unlock reminder',
    message: 'Enter your privacy password to reveal this reminder until the page reloads.',
    submitLabel: 'Unlock',
  }, async (pw) => {
    try {
      const data = await API.post(`/api/reminders/${id}/unlock`, { password: pw });
      state.revealed.add(id);
      state.revealedData.set(id, data);
      closeDrawer();
      showToast('Reminder revealed');
      await rerender();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// unhideReminder removes hiding permanently after a password check.
function unhideReminder(id, rerender) {
  promptPrivacyPassword({
    title: 'Unhide reminder',
    message: 'Enter your privacy password to remove hiding permanently.',
    submitLabel: 'Unhide',
  }, async (pw) => {
    try {
      await API.post(`/api/reminders/${id}/unhide`, { password: pw });
      state.revealed.delete(id);
      state.revealedData.delete(id);
      closeDrawer();
      showToast('Reminder unhidden');
      await rerender();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// promptUnlockReminder resolves with the full reminder payload after a
// successful unlock, or null when the user cancels. Used before editing.
function promptUnlockReminder(id, message) {
  return new Promise((resolve) => {
    promptPrivacyPassword({ title: 'Hidden reminder', message, submitLabel: 'Unlock' }, async (pw) => {
      try {
        const data = await API.post(`/api/reminders/${id}/unlock`, { password: pw });
        state.revealed.add(id);
        state.revealedData.set(id, data);
        closeDrawer();
        resolve(data);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// privacyFieldsHTML is the form section for hiding a reminder. Hiding itself
// is free; the inline password field only appears when the account does not
// have a privacy password yet.
function privacyFieldsHTML(privacyEnabled) {
  return `
    <fieldset class="field privacy-fields">
      <legend><span class="form-label-icon">${actionIconSVG('lock')}Privacy</span></legend>
      <label class="privacy-toggle">
        <input id="r-hidden" type="checkbox">
        <span>Hide this reminder${privacyEnabled ? '' : ' <span style="text-transform:none;font-weight:400">(sets your privacy password)</span>'}</span>
      </label>
      ${privacyEnabled ? '' : `
      <div id="r-privacy-pw-wrap" style="display:none">
        <label class="field-label" for="r-privacy-pw">Privacy password</label>
        <input id="r-privacy-pw" type="password" autocomplete="new-password" placeholder="Min 8 characters">
        <p class="privacy-hint">One password for all hidden reminders. You'll need it to unhide — there is no recovery.</p>
      </div>`}
    </fieldset>`;
}

function appendPrivacyToBody(drawer, body) {
  const hiddenToggle = drawer.querySelector('#r-hidden');
  if (hiddenToggle?.checked) {
    body.hidden = true;
    const pw = drawer.querySelector('#r-privacy-pw')?.value;
    if (pw) body.privacy_password = pw;
  }
}

async function runReminderAction(btn, rerender) {
  const id = btn.dataset.id;
  const action = btn.dataset.action;
  if (action === 'detail') {
    const open = window.openReminderDrawer;
    if (typeof open === 'function') await open(id);
    else showToast('Details not available', 'error');
    return;
  }
  if (action === 'pin') await API.patch(`/api/reminders/${id}`, { pinned: true });
  if (action === 'unpin') await API.patch(`/api/reminders/${id}`, { pinned: false });
  if (action === 'done') await API.post(`/api/reminders/${id}/done`);
  if (action === 'pause') await API.post(`/api/reminders/${id}/pause`);
  if (action === 'resume') await API.post(`/api/reminders/${id}/resume`);
  if (action === 'snooze') {
    let until;
    if (btn.dataset.snooze === 'tomorrow9') {
      until = snoozeUntilTomorrow9am();
    } else {
      const mins = parseInt(btn.dataset.snoozeMinutes, 10);
      if (!mins) {
        showToast('Invalid snooze', 'error');
        return;
      }
      until = new Date(Date.now() + mins * 60 * 1000);
    }
    await API.post(`/api/reminders/${id}/snooze`, { until: until.toISOString() });
  }
  if (action === 'unlock') {
    unlockReminder(id, rerender);
    return;
  }
  if (action === 'unhide') {
    unhideReminder(id, rerender);
    return;
  }
  if (action === 'delete') {
    confirmDeleteReminder(id, rerender);
    return;
  }
  // Any change to a hidden reminder invalidates what was revealed, so the
  // card re-masks until it is unlocked again.
  state.revealed.delete(id);
  state.revealedData.delete(id);
  showToast(action === 'done' ? 'Nice — done' : 'Updated');
  await rerender();
}

function bindReminderActions(container, rerender) {
  container.querySelectorAll('[data-action]').forEach((btn) => {
    if (btn.classList.contains('row-check')) {
      btn.addEventListener('change', async () => {
        try {
          await runReminderAction(btn, rerender);
        } catch (err) {
          btn.checked = false;
          showToast(err.message, 'error');
        }
      });
      return;
    }
    btn.addEventListener('click', async () => {
      try {
        closeAllMenus();
        await runReminderAction(btn, rerender);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ---------------------------------------------------------------- today

function statTilesHTML(m) {
  const primary = (pill, cls, icon, label, num, ctx) => `
    <button class="stat-tile summary-primary ${cls}" type="button" data-pill="${pill}">
      <span class="summary-icon" aria-hidden="true">${actionIconSVG(icon)}</span>
      <span class="summary-primary-copy"><span>${label}</span><small>${ctx}</small></span>
      <strong>${num}</strong>
    </button>`;
  const secondary = (pill, icon, label, num, context) => `
    <button class="stat-tile summary-secondary" type="button" data-pill="${pill}" aria-label="${label}: ${num}, ${context}">
      <span class="summary-secondary-icon" aria-hidden="true">${actionIconSVG(icon)}</span>
      <span>${label}</span><strong>${num}</strong>
    </button>`;
  return `
    <section class="summary-panel" aria-label="Reminder summary">
      <div class="summary-primary-row">
        ${primary('today', 'due-today', 'sun', 'Due today', m.today, m.todayCtx)}
        ${primary('overdue', m.overdue ? 'has-overdue' : '', 'clock', 'Overdue', m.overdue, m.overdueCtx)}
      </div>
      <div class="summary-secondary-row" role="group" aria-label="More reminder views">
        ${secondary('upcoming', 'calendar', 'Upcoming', m.upcoming, 'scheduled ahead')}
        ${secondary('paused', 'pause', 'Paused', m.paused, 'paused reminders')}
        ${secondary('done', 'check', 'Completed', m.doneWeek, 'this week')}
      </div>
    </section>`;
}

function bindStatTiles() {
  document.querySelectorAll('.stat-tile[data-pill]').forEach((tile) => {
    tile.addEventListener('click', () => {
      const which = tile.dataset.pill;
      state.filter = which === 'done' ? 'done-week' : which;
      state.search = '';
      state.listFilter = '';
      state.listFilterName = '';
      location.hash = '#/reminders';
    });
  });
}

async function renderToday() {
  await loadReminders();
  const now = new Date();
  const overdue = state.reminders.filter((r) => isOverdue(r));
  const today = state.reminders.filter((r) => {
    const d = new Date(effectiveDueTime(r));
    return d.toDateString() === now.toDateString()
      && r.status !== 'done' && r.status !== 'cancelled'
      && !isOverdue(r);
  });
  const upcoming = state.reminders.filter((r) => {
    const d = new Date(effectiveDueTime(r));
    return d > now
      && (r.status === 'scheduled' || r.status === 'paused')
      && d.toDateString() !== now.toDateString();
  });
  const paused = state.reminders.filter((r) => r.status === 'paused').length;
  const upcomingAll = state.reminders.filter((r) => {
    const d = new Date(effectiveDueTime(r));
    return d > now && r.status === 'scheduled';
  });
  const upcomingCount = upcomingAll.length;
  const doneToday = state.reminders.filter((r) => {
    const d = new Date(r.due_at);
    return r.status === 'done' && d.toDateString() === now.toDateString();
  }).length;
  const doneWeek = state.reminders.filter((r) => {
    if (r.status !== 'done' || !r.completed_at) return false;
    return (now - new Date(r.completed_at)) / 86400000 <= 7;
  }).length;
  const oldestOverdue = overdue.reduce((a, r) => (effectiveDueTime(r) < effectiveDueTime(a) ? r : a), overdue[0]);
  const nextUp = upcomingAll.slice().sort((a, b) => effectiveDueTime(a) - effectiveDueTime(b))[0];
  const sortByPinned = (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
  today.sort(sortByPinned);
  overdue.sort(sortByPinned);
  upcoming.sort(sortByPinned);

  const main = `
    <div class="page-header-row">
      <div>
        <h1 class="page-title">Today</h1>
        <p class="page-sub">${now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      </div>
    </div>
    ${statTilesHTML({
      today: today.length,
      todayCtx: today.length || doneToday ? `${doneToday} done of ${today.length + doneToday}` : 'nothing scheduled',
      overdue: overdue.length,
      overdueCtx: overdue.length ? `oldest ${overdueAge(oldestOverdue)}` : 'all clear',
      upcoming: upcomingCount,
      upcomingCtx: nextUp ? `next: ${escapeHTML(nextUp.title.length > 26 ? nextUp.title.slice(0, 26) + '…' : nextUp.title)}` : 'nothing ahead',
      paused,
      doneWeek,
    })}
    ${overdue.length ? `
      <div class="sec-head overdue"><h2>Overdue</h2><span class="sec-count">${overdue.length}</span>
        <a class="sec-link" href="#/review-overdue">Review overdue →</a></div>
      <div class="reminder-list">${overdue.map((r) => reminderRowHTML(r)).join('')}</div>` : ''}
    ${today.length ? `
      <div class="sec-head"><h2>Today</h2><span class="sec-count">${today.length}</span></div>
      <div class="reminder-list" id="today-list">${today.map((r) => reminderRowHTML(r)).join('')}</div>` : ''}
    ${upcomingGroupsHTML(upcoming, now)}
  `;
  document.getElementById('app').innerHTML = shellHTML('/today', main);
  bindShell('/today');
  bindStatTiles();
  bindReminderActions(document.getElementById('app'), () => renderToday());
  bindUpcomingShowMore();
}

// Review scheduled reminders using their effective delivery time, including snoozes.
function reviewDueTime(item) {
  return effectiveDueTime(item);
}

function reviewQuickDate(days, zone) {
  const day = parseYMD(vacationZoneParts(new Date(), zone).date);
  day.setDate(day.getDate() + days);
  return vacationUntilISO(localDateParts(day).date, '09:00', zone);
}

function reviewItemTitle(item) {
  if (item.hidden) return state.revealedData.get(item.id)?.title || 'Hidden reminder';
  return item.title;
}

function reviewItemLocked(item) {
  return item.hidden && !state.revealedData.has(item.id);
}

async function renderOverdueReview() {
  if (!overdueReviewSession) {
    try {
      const data = await API.get('/api/reminders');
      const items = (data.reminders || [])
        .filter((item) => item.status === 'scheduled' && reviewDueTime(item) < Date.now())
        .sort((a, b) => reviewDueTime(a) - reviewDueTime(b));
      overdueReviewSession = { items, queue: items.map((item) => item.id), reviewed: new Set(), selected: new Set(), busy: false };
    } catch (err) {
      document.getElementById('app').innerHTML = shellHTML('/today',
        `<h1 class="page-title">Overdue review</h1>${emptyState('Could not load reminders', escapeHTML(err.message), '<button class="btn" id="review-retry">Retry</button>', 'warn')}`);
      bindShell('/today');
      document.getElementById('review-retry').onclick = renderOverdueReview;
      return;
    }
  }
  const session = overdueReviewSession;
  const byId = new Map(session.items.map((item) => [item.id, item]));
  const current = byId.get(session.queue[0]);
  const zone = safeTimeZone(state.user?.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const remaining = session.queue.map((id) => byId.get(id)).filter(Boolean);
  const main = `
    <div class="overdue-review-page">
      <a class="crumb-back" href="#/today">${actionIconSVG('arrow-left')}Back to Today</a>
      <h1 class="page-title">Overdue review</h1>
      <p class="page-sub">Work through overdue reminders at your own pace.</p>
      <section class="card review-progress" aria-label="Review progress">
        <div><strong>${session.reviewed.size} of ${session.items.length} reviewed</strong>
          <span>${remaining.length} remaining</span></div>
        <progress max="${Math.max(1, session.items.length)}" value="${session.reviewed.size}"></progress>
      </section>
      ${current ? `
        <section class="card review-current">
          <div class="review-kicker">Current reminder</div>
          <h2>${escapeHTML(reviewItemTitle(current))}</h2>
          <p class="review-meta">${escapeHTML(formatDue(new Date(reviewDueTime(current)).toISOString(), zone))}
            · ${escapeHTML(overdueAge({ due_at: new Date(reviewDueTime(current)).toISOString() }))}</p>
          ${!reviewItemLocked(current) && (state.revealedData.get(current.id) || current).description
            ? `<p class="review-notes">${escapeHTML((state.revealedData.get(current.id) || current).description)}</p>` : ''}
          <div class="review-actions">
            ${reviewItemLocked(current)
              ? `<button class="btn btn-primary" data-review-unlock="${escapeHTML(current.id)}">Unlock reminder</button>`
              : `<button class="btn btn-primary" data-review-action="done">Mark done</button>
                <button class="btn" data-review-action="tomorrow">Tomorrow</button>
                <button class="btn" data-review-action="week">Next week</button>
                <button class="btn" data-review-action="date">Choose date</button>`}
            <button class="btn btn-ghost" data-review-action="skip">Skip for now</button>
          </div>
          <p class="review-hint">Tomorrow and next week move the due time to 09:00 in ${escapeHTML(zone)}.</p>
        </section>
        <details class="card review-bulk">
          <summary>Reschedule multiple reminders</summary>
          <p class="review-hint">Select reminders to move to the same date and time.</p>
          <label class="review-select-all"><input type="checkbox" id="review-select-all"> Select all available</label>
          <div class="review-check-list">
            ${remaining.map((item) => `<label><input type="checkbox" data-review-select="${escapeHTML(item.id)}"
              ${reviewItemLocked(item) ? 'disabled' : ''} ${session.selected.has(item.id) ? 'checked' : ''}>
              <span>${escapeHTML(reviewItemTitle(item))}</span></label>`).join('')}
          </div>
          <button class="btn btn-primary" id="review-bulk-date" disabled>Choose date for selected</button>
        </details>
      ` : `<section class="card review-complete"><h2>All clear</h2><p>No reminders left in this review.</p><a class="btn btn-primary" href="#/today">Back to Today</a></section>`}
    </div>`;
  document.getElementById('app').innerHTML = shellHTML('/today', main, 'Overdue review');
  bindShell('/today');
  const root = document.querySelector('.overdue-review-page');
  if (!current) return;
  const updateSelection = () => {
    const boxes = [...root.querySelectorAll('[data-review-select]:not(:disabled)')];
    const all = root.querySelector('#review-select-all');
    all.checked = boxes.length > 0 && boxes.every((box) => box.checked);
    all.indeterminate = boxes.some((box) => box.checked) && !all.checked;
    all.disabled = boxes.length === 0;
    const button = root.querySelector('#review-bulk-date');
    button.disabled = session.selected.size === 0;
    button.textContent = session.selected.size ? `Choose date for ${session.selected.size} selected` : 'Choose date for selected';
  };
  const apply = async (ids, due, done = false) => {
    if (session.busy || !ids.length) return false;
    session.busy = true;
    root.querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
    let successes = 0;
    let failure = '';
    for (const id of ids) {
      try {
        if (done) await API.post(`/api/reminders/${id}/done`);
        else await API.patch(`/api/reminders/${id}`, { due_at: due });
        session.reviewed.add(id);
        session.selected.delete(id);
        session.queue = session.queue.filter((queued) => queued !== id);
        state.revealed.delete(id);
        state.revealedData.delete(id);
        successes++;
      } catch (err) { failure = err.message; }
    }
    session.busy = false;
    if (failure) showToast(`${successes} of ${ids.length} updated. ${failure}`, 'error');
    else showToast(done ? 'Reminder marked done' : `${successes} reminder${successes === 1 ? '' : 's'} rescheduled`);
    if (overdueReviewSession === session && location.hash === '#/review-overdue') await renderOverdueReview();
    return successes > 0;
  };
  const chooseDate = (ids) => {
    const tomorrow = reviewQuickDate(1, zone);
    const parts = vacationZoneParts(new Date(tomorrow), zone);
    const drawer = openDrawer('Reschedule reminders', `
      <div class="field"><label for="review-date">New due date and time</label>
        <input id="review-date" type="datetime-local" value="${parts.date}T${parts.time}" required></div>
      <p class="review-hint">Times use ${escapeHTML(zone)}. This moves ${ids.length} reminder${ids.length === 1 ? '' : 's'}.</p>
    `, '<button class="btn" data-close-drawer>Cancel</button><button class="btn btn-primary" id="review-confirm">Reschedule</button>');
    drawer.querySelector('#review-confirm').onclick = async (event) => {
      const value = drawer.querySelector('#review-date').value;
      const [day, time] = value.split('T');
      const iso = day && time ? vacationUntilISO(day, time.slice(0, 5), zone) : '';
      if (!iso || new Date(iso) <= new Date()) return showToast('Choose a valid future date and time', 'error');
      event.currentTarget.disabled = true;
      const updated = await apply(ids, iso);
      if (updated) closeDrawer();
      else if (drawer.isConnected) eventTargetEnable(drawer);
    };
  };
  root.addEventListener('change', (event) => {
    const box = event.target;
    if (box.id === 'review-select-all') {
      root.querySelectorAll('[data-review-select]:not(:disabled)').forEach((el) => {
        el.checked = box.checked;
        if (el.checked) session.selected.add(el.dataset.reviewSelect);
        else session.selected.delete(el.dataset.reviewSelect);
      });
    } else if (box.matches('[data-review-select]')) {
      if (box.checked) session.selected.add(box.dataset.reviewSelect);
      else session.selected.delete(box.dataset.reviewSelect);
    }
    updateSelection();
  });
  root.addEventListener('click', async (event) => {
    const unlock = event.target.closest('[data-review-unlock]');
    if (unlock) return unlockReminder(unlock.dataset.reviewUnlock, renderOverdueReview);
    if (event.target.closest('#review-bulk-date')) return chooseDate([...session.selected]);
    const action = event.target.closest('[data-review-action]')?.dataset.reviewAction;
    if (!action || session.busy) return;
    if (action === 'skip') {
      if (session.queue.length === 1) {
        location.hash = '#/today';
        return;
      }
      session.queue.push(session.queue.shift());
      return renderOverdueReview();
    }
    if (action === 'date') return chooseDate([current.id]);
    if (action === 'done') return apply([current.id], '', true);
    return apply([current.id], reviewQuickDate(action === 'tomorrow' ? 1 : 7, zone));
  });
  updateSelection();
}

function eventTargetEnable(drawer) {
  const button = drawer.querySelector('#review-confirm');
  if (button) button.disabled = false;
}

function upcomingDayLabel(date, now) {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const in7 = new Date(now);
  in7.setDate(now.getDate() + 7);
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  if (date <= in7) return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

function upcomingGroupsHTML(upcoming, now) {
  if (!upcoming.length) return '';
  const groups = [];
  const seen = new Map();
  for (const r of upcoming) {
    const d = new Date(effectiveDueTime(r));
    const key = d.toDateString();
    if (!seen.has(key)) {
      seen.set(key, groups.length);
      groups.push({ label: upcomingDayLabel(d, now), items: [] });
    }
    groups[seen.get(key)].items.push(r);
  }

  const INITIAL_GROUPS = 3;
  const visibleGroups = groups.slice(0, INITIAL_GROUPS);
  const hiddenGroups = groups.slice(INITIAL_GROUPS);
  const hasMore = hiddenGroups.length > 0;

  function groupHTML(g) {
    return `
      <div class="upcoming-group">
        <div class="sec-head"><h2>${escapeHTML(g.label)}</h2><span class="sec-count">${g.items.length}</span></div>
        <div class="reminder-list">${g.items.map((r) => reminderRowHTML(r)).join('')}</div>
      </div>`;
  }

  const hiddenHTML = hiddenGroups.map(groupHTML).join('');
  const totalHidden = hiddenGroups.reduce((n, g) => n + g.items.length, 0);

  return `
    <div class="sec-head" style="margin-top:28px">
      <h2>Upcoming</h2><span class="sec-count">${upcoming.length}</span>
      <a href="#/reminders" class="sec-link">View all →</a>
    </div>
    <div id="upcoming-groups">
      ${visibleGroups.map(groupHTML).join('')}
      ${hasMore ? `
        <div id="upcoming-hidden" hidden>${hiddenHTML}</div>
        <button class="btn btn-ghost btn-sm" id="upcoming-show-more">Show ${totalHidden} more reminder${totalHidden !== 1 ? 's' : ''}</button>
      ` : ''}
    </div>
  `;
}

function bindUpcomingShowMore() {
  document.getElementById('upcoming-show-more')?.addEventListener('click', (e) => {
    const hidden = document.getElementById('upcoming-hidden');
    const btn = e.currentTarget;
    if (hidden) hidden.hidden = false;
    btn.remove();
  });
}

// ---------------------------------------------------------------- all reminders

function dateGroupLabel(d, now) {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

// Groups a flat reminder list into display sections; done items sink to the end.
function groupReminders(items, now) {
  const groups = [];
  const seen = new Map();
  const doneItems = [];
  const push = (key, label, cls, item) => {
    if (!seen.has(key)) {
      seen.set(key, groups.length);
      groups.push({ key, label, cls, items: [] });
    }
    groups[seen.get(key)].items.push(item);
  };
  for (const r of items) {
    if (r.status === 'done') { doneItems.push(r); continue; }
    if (isOverdue(r)) { push('overdue', 'Overdue', 'overdue', r); continue; }
    const d = new Date(effectiveDueTime(r));
    push(`d-${d.toDateString()}`, dateGroupLabel(d, now), '', r);
  }
  if (doneItems.length) push('done', 'Completed', '', ...doneItems);
  return groups;
}

async function renderReminders() {
  const q = state.search.trim();
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  await loadReminders(params.toString() ? `?${params}` : '');

  let items = state.reminders.slice();
  const filterNow = new Date();
  const summaryFilters = {
    today: (r) => new Date(effectiveDueTime(r)).toDateString() === filterNow.toDateString()
      && r.status !== 'done' && r.status !== 'cancelled' && !isOverdue(r),
    overdue: (r) => isOverdue(r),
    upcoming: (r) => r.status === 'scheduled' && effectiveDueTime(r) > filterNow.getTime(),
    'done-week': (r) => r.status === 'done' && r.completed_at
      && filterNow - new Date(r.completed_at) <= 7 * 86400000,
  };
  if (summaryFilters[state.filter]) items = items.filter(summaryFilters[state.filter]);
  else if (state.filter !== 'all') items = items.filter((r) => r.status === state.filter);
  if (state.listFilter) items = items.filter((r) => r.list_id === state.listFilter);

  const sortMode = localStorage.getItem('drRemSort') || 'smart';
  const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
  const byDue = (a, b) => new Date(a.due_at) - new Date(b.due_at);
  const byPinned = (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
  const sorters = {
    smart: (a, b) => byPinned(a, b) || byDue(a, b),
    due: byDue,
    newest: (a, b) => new Date(b.created_at) - new Date(a.created_at),
    priority: (a, b) => (PRIORITY_RANK[a.priority || 'normal'] - PRIORITY_RANK[b.priority || 'normal']) || byDue(a, b),
    title: (a, b) => (a.title || '').localeCompare(b.title || ''),
  };
  items.sort(sorters[sortMode] || sorters.smart);
  const pinnedItems = sortMode === 'smart' ? items.filter((r) => r.pinned) : [];
  const unpinned = sortMode === 'smart' ? items.filter((r) => !r.pinned) : items;

  const now = new Date();
  const counts = {
    all: state.reminders.length,
    scheduled: state.reminders.filter((r) => r.status === 'scheduled').length,
    paused: state.reminders.filter((r) => r.status === 'paused').length,
    done: state.reminders.filter((r) => r.status === 'done').length,
  };
  const filters = ['all', 'scheduled', 'paused', 'done'];
  const summaryLabels = { today: 'Due today', overdue: 'Overdue', upcoming: 'Upcoming', 'done-week': 'Completed this week' };
  if (summaryLabels[state.filter]) {
    filters.push(state.filter);
    counts[state.filter] = items.length;
  }
  const chips = filters.map((f) =>
    `<button class="filter-chip ${state.filter === f ? 'active' : ''}" data-filter="${f}"><b>${summaryLabels[f] || (f === 'all' ? 'All' : f)}</b><span class="chip-count">${counts[f]}</span></button>`
  ).join('');

  const listFilterName = state.listFilter
    ? (state.listFilterName || state.listFilter.slice(0, 8))
    : '';

  const groups = groupReminders(unpinned, now);
  const pinnedHTML = pinnedItems.length
    ? `<div class="sec-head"><h2>${iconHTML('pin')} Pinned</h2><span class="sec-count">${pinnedItems.length}</span></div>
       <div class="reminder-list">${pinnedItems.map((r) => reminderRowHTML(r)).join('')}</div>`
    : '';
  const groupedHTML = pinnedHTML + (groups.length
    ? groups.map((g) => `
        <div class="sec-head ${g.cls}"><h2>${escapeHTML(g.label)}</h2><span class="sec-count">${g.items.length}</span></div>
        <div class="reminder-list">${g.items.map((r) => reminderRowHTML(r)).join('')}</div>`).join('')
    : (pinnedHTML ? '' : emptyState(q ? 'No matches' : 'No reminders', q ? `Nothing matches “${escapeHTML(q)}”.` : 'Create one to get started.', '', q ? 'search' : 'inbox')));

  const main = `
    <div class="reminders-page">
    <div class="page-header-row">
      <div>
        <h1 class="page-title">All reminders</h1>
        <p class="page-sub">${items.length === state.reminders.length ? `${items.length} reminder${items.length === 1 ? '' : 's'}` : `${items.length} of ${state.reminders.length} reminders`}</p>
      </div>
    </div>
    <div class="list-tools">
      <span class="list-tools-search">${actionIconSVG('search')}<input id="list-search" type="search" placeholder="Search by title…" value="${escapeHTML(state.search)}" aria-label="Search reminders"></span>
      <details class="rem-sort" id="rem-sort">
        <summary aria-label="Sort reminders">${actionIconSVG('arrow-down-up')}<span>Sort</span>${actionIconSVG('chevron-down')}</summary>
        <div class="rem-sort-menu" aria-label="Sort order">
          <div class="rem-sort-heading">Sort by</div>
          ${[['smart', 'Smart', 'Pinned first, then due date'], ['due', 'Due date', 'Earliest first'], ['newest', 'Newest first', 'Recently created'], ['priority', 'Priority', 'Urgent first'], ['title', 'Title A–Z', 'Alphabetical']].map(([value, label, hint]) => `
            <button type="button" data-sort-value="${value}" aria-pressed="${sortMode === value}">
              <span><strong>${label}</strong><small>${hint}</small></span>${sortMode === value ? actionIconSVG('check') : ''}
            </button>`).join('')}
        </div>
      </details>
    </div>
    ${state.listFilter ? `<div class="pill-row"><span class="pill-note">${iconHTML('list')}List: ${escapeHTML(listFilterName)}<button id="clear-list-filter" aria-label="Clear list filter">${actionIconSVG('x')}</button></span></div>` : ''}
    <div class="filter-row" role="group" aria-label="Filter reminders">${chips}</div>
    ${groupedHTML}
    </div>
  `;
  document.getElementById('app').innerHTML = shellHTML('/reminders', main);
  bindShell('/reminders');
  bindReminderActions(document.getElementById('app'), () => renderReminders());

  const searchInput = document.getElementById('list-search');
  if (state.searchFocus) {
    state.searchFocus = false;
    searchInput?.focus();
    searchInput?.select();
  }
  let debounce = null;
  searchInput?.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const keepFocus = document.activeElement === searchInput;
      const cursor = searchInput.selectionStart;
      state.search = searchInput.value;
      await renderReminders();
      if (keepFocus) {
        const input = document.getElementById('list-search');
        input?.focus();
        if (cursor != null) input?.setSelectionRange(cursor, cursor);
      }
    }, 300);
  });
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      renderReminders();
    });
  });
  document.querySelectorAll('[data-sort-value]').forEach((option) => {
    option.addEventListener('click', () => {
      localStorage.setItem('drRemSort', option.dataset.sortValue);
      renderReminders();
    });
  });
  document.getElementById('rem-sort')?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.currentTarget.open = false;
      e.currentTarget.querySelector('summary')?.focus();
    }
  });
  document.getElementById('clear-list-filter')?.addEventListener('click', () => {
    state.listFilter = '';
    state.listFilterName = '';
    renderReminders();
  });
}

// ---------------------------------------------------------------- settings

async function renderSettings(route = '/settings') {
  if (route === '/settings/vacation') {
    await renderVacationSettings();
    return;
  }
  if (route === '/settings/notifications') {
    await renderNotificationSettings();
    return;
  }
  if (route === '/settings/privacy') {
    await renderPrivacySettings();
    return;
  }
  let notifyCfg = {};
  try { notifyCfg = await API.get('/api/me/notify'); } catch {}
  const emailStatus = notifyCfg.email_enabled ? 'Email on' : (notifyCfg.channels?.email_configured ? 'Email off' : 'Not configured');
  const tgStatus = notifyCfg.telegram_linked ? 'Telegram linked' : 'Not linked';
  const settingLink = (href, icon, tone, title, description, status = '') => `
    <a class="setting-row" href="${href}">
      <span class="setting-icon ${tone}" aria-hidden="true">${actionIconSVG(icon)}</span>
      <span class="setting-copy"><strong>${title}</strong><span>${description}</span>${status ? `<small>${escapeHTML(status)}</small>` : ''}</span>
      <span class="setting-arrow" aria-hidden="true">${actionIconSVG('chevron-right')}</span>
    </a>`;
  const main = `
    <div class="settings-home">
    <h1 class="page-title">Settings</h1>
    <p class="page-sub">Manage your account and preferences.</p>
    <section class="setting-group"><h2>Reminders and delivery</h2><div class="setting-list">
      ${settingLink('#/settings/notifications', 'bell', 'warm', 'Notifications', 'Email, Telegram and advance warnings', emailStatus + ' · ' + tgStatus)}
      ${settingLink('#/settings/wording', 'mail', 'rose', 'Message wording', 'Choose how reminder messages read')}
      ${settingLink('#/settings/vacation', 'moon', 'violet', 'Vacation &amp; pause', 'Pause notifications while you are away', state.user?.notifications_paused ? 'Notifications paused' : '')}
    </div></section>
    <section class="setting-group"><h2>Account and privacy</h2><div class="setting-list">
      <button type="button" class="setting-row" id="open-profile">
        <span class="setting-icon blue" aria-hidden="true">${actionIconSVG('panel')}</span>
        <span class="setting-copy"><strong>Profile</strong><span>${escapeHTML(state.user.email)} · ${escapeHTML(state.user.timezone)}</span></span>
        <span class="setting-arrow" aria-hidden="true">${actionIconSVG('chevron-right')}</span>
      </button>
      ${settingLink('#/settings/privacy', 'lock', 'green', 'Privacy', 'Protect hidden reminders with a password', state.user?.privacy_enabled ? 'Password set' : 'Password not set')}
    </div></section>
    <section class="setting-group"><h2>Data and connections</h2><div class="setting-list">
      <div class="setting-row setting-export">
        <span class="setting-icon blue" aria-hidden="true">${actionIconSVG('download')}</span>
        <span class="setting-copy"><strong>Data export</strong><span>Download your reminders</span></span>
        <span class="setting-export-actions"><a href="${API.url('/api/export/json')}" download>JSON</a><a href="${API.url('/api/export/ical')}" download>iCal</a></span>
      </div>
      <div class="setting-row setting-disabled">
        <span class="setting-icon neutral" aria-hidden="true">${actionIconSVG('calendar')}</span>
        <span class="setting-copy"><strong>Google sync</strong><span>Connect Google Calendar</span></span>
        <span class="setting-soon">Coming soon</span>
      </div>
    </div></section>
    </div>
  `;
  document.getElementById('app').innerHTML = shellHTML('/settings', main);
  bindShell('/settings');
  document.getElementById('open-profile')?.addEventListener('click', openProfileDrawer);
}

function openProfileDrawer() {
  const drawer = openDrawer('Profile', `
    <section class="profile-section" aria-labelledby="profile-details-title">
    <h3 id="profile-details-title">Account details</h3>
    <p class="profile-description">Update your name and display timezone.</p>
    <div class="field">
      <label for="p-name">Display name</label>
      <input id="p-name" value="${escapeHTML(state.user.display_name || '')}" maxlength="80">
    </div>
    <div class="field">
      <label for="p-tz">Timezone</label>
      <input id="p-tz" value="${escapeHTML(state.user.timezone || '')}" placeholder="Asia/Kolkata" list="p-tz-list">
      <datalist id="p-tz-list">
        ${['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'].map((z) => `<option value="${z}"></option>`).join('')}
      </datalist>
      <p class="profile-hint">Pick from the list or enter an IANA timezone.</p>
    </div>
    <div class="profile-actions">
      <button class="btn btn-primary" id="p-save">Save profile</button>
    </div>
    </section>
    <section class="profile-section" aria-labelledby="profile-password-title">
    <h3 id="profile-password-title">Change password</h3>
    <p class="profile-description">Changing your password signs you out everywhere else.</p>
    <div class="field"><label for="p-cur">Current password</label><input id="p-cur" type="password" autocomplete="current-password"></div>
    <div class="field"><label for="p-new">New password</label><input id="p-new" type="password" autocomplete="new-password" minlength="8" placeholder="At least 8 characters"></div>
    <div class="field"><label for="p-new2">Repeat new password</label><input id="p-new2" type="password" autocomplete="new-password"></div>
    <div class="profile-actions"><button class="btn" id="p-pass">Change password</button></div>
    </section>
  `, '<button class="btn" type="button" data-close-drawer>Close</button>');
  drawer.classList.add('profile-drawer');
  drawer.setAttribute('aria-label', 'Profile');
  const header = drawer.querySelector('.drawer-header');
  const heading = header.querySelector('h2');
  heading.removeAttribute('style');
  const title = document.createElement('div');
  title.className = 'profile-header-title';
  title.innerHTML = '<span class="setting-icon blue" aria-hidden="true">' + actionIconSVG('panel') + '</span>';
  heading.replaceWith(title);
  title.append(heading);

  drawer.querySelector('#p-save').addEventListener('click', async () => {
    const body = {};
    const name = drawer.querySelector('#p-name').value.trim();
    const tz = drawer.querySelector('#p-tz').value.trim();
    if (name !== (state.user.display_name || '')) body.display_name = name;
    if (tz && tz !== state.user.timezone) body.timezone = tz;
    if (!Object.keys(body).length) {
      showToast('Nothing to save');
      return;
    }
    try {
      state.user = await API.patch('/api/me', body);
      showToast('Profile saved');
      renderSettings('/settings');
      closeDrawer();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  drawer.querySelector('#p-pass').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const cur = drawer.querySelector('#p-cur').value;
    const nw = drawer.querySelector('#p-new').value;
    const nw2 = drawer.querySelector('#p-new2').value;
    if (!cur || !nw) return showToast('Fill in both password fields', 'error');
    if (nw !== nw2) return showToast('New passwords do not match', 'error');
    btn.disabled = true;
    try {
      await API.post('/api/me/password', { current_password: cur, new_password: nw });
      closeDrawer();
      showToast('Password changed');
      renderSettings('/settings');
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
    }
  });
}

function vacationZoneParts(date, zone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function vacationUntilISO(day, time, zone) {
  const target = Date.parse(day + 'T' + time + ':00Z');
  if (!Number.isFinite(target)) return '';
  let instant = target;
  for (let i = 0; i < 4; i++) {
    const parts = vacationZoneParts(new Date(instant), zone);
    const wall = Date.parse(parts.date + 'T' + parts.time + ':00Z');
    if (wall === target) return new Date(instant).toISOString();
    instant += target - wall;
  }
  return '';
}

function bindVacationPicker() {
  const picker = document.querySelector('.vacation-picker');
  if (!picker) return () => '';
  const zone = safeTimeZone(state.user?.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = vacationZoneParts(new Date(), zone).date;
  let selected = '';
  let month = parseYMD(today);
  const calendar = picker.querySelector('.vacation-calendar');
  const time = picker.querySelector('#pause-time');
  const summary = picker.querySelector('.vacation-selection');
  const trigger = picker.querySelector('.vacation-trigger');
  const popup = picker.querySelector('.vacation-popover');
  const close = () => {
    popup.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus();
  };
  const refresh = () => {
    calendar.innerHTML = dueCalendarHTML(selected, month, today);
    const label = calendar.querySelector('.due-cal-label');
    const firstYear = Number(today.slice(0, 4));
    const makeSelector = (kind, value, options) => {
      const control = document.createElement('div');
      control.className = 'vacation-select-control';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vacation-select vacation-' + kind;
      const selectedOption = options.find((option) => option.value === value);
      button.textContent = (selectedOption.shortLabel || selectedOption.label) + ' ▾';
      button.setAttribute('aria-label', kind[0].toUpperCase() + kind.slice(1) + ': ' + button.textContent.slice(0, -2));
      button.setAttribute('aria-haspopup', 'listbox');
      button.setAttribute('aria-expanded', 'false');
      const menu = document.createElement('div');
      menu.className = 'vacation-select-menu vacation-' + kind + '-menu';
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', kind === 'month' ? 'Month' : 'Year');
      menu.hidden = true;
      options.forEach((item) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(item.value === value));
        option.dataset.vacationChoice = String(item.value);
        option.disabled = Boolean(item.disabled);
        option.textContent = item.label;
        menu.append(option);
      });
      control.append(button, menu);
      return control;
    };
    const months = Array.from({ length: 12 }, (_, i) => ({
      value: i,
      label: new Date(2024, i, 1).toLocaleDateString(undefined, { month: 'long' }),
      shortLabel: new Date(2024, i, 1).toLocaleDateString(undefined, { month: 'short' }),
      disabled: month.getFullYear() === firstYear && i < Number(today.slice(5, 7)) - 1,
    }));
    const years = Array.from({ length: Math.max(100, month.getFullYear() - firstYear) + 1 },
      (_, i) => ({ value: firstYear + i, label: String(firstYear + i) }));
    const selectors = document.createElement('div');
    selectors.className = 'vacation-date-selectors';
    selectors.append(makeSelector('month', month.getMonth(), months), makeSelector('year', month.getFullYear(), years));
    label.replaceWith(selectors);
    calendar.querySelectorAll('[data-due-pick]').forEach((button) => {
      button.disabled = button.dataset.duePick < today;
      button.setAttribute('aria-pressed', String(button.dataset.duePick === selected));
    });
    const monthKey = localDateParts(month).date.slice(0, 7);
    calendar.querySelector('[data-due-month-shift="-1"]').disabled = monthKey <= today.slice(0, 7);
    picker.querySelector('.vacation-time').hidden = !selected;
    summary.textContent = selected
      ? parseYMD(selected).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + time.value
      : 'No end date';
    picker.querySelectorAll('[data-pause-quick]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.pauseQuick === 'none' && !selected));
    });
  };
  const positionPopup = () => {
    const rect = trigger.getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav')?.getBoundingClientRect();
    const bottom = nav && nav.height && nav.top > rect.bottom && nav.top < window.innerHeight
      ? nav.top : window.innerHeight;
    const below = bottom - rect.bottom - 12;
    const above = rect.top - 12;
    const opensUp = below < popup.scrollHeight && above > below;
    popup.classList.toggle('opens-up', opensUp);
    popup.style.maxHeight = Math.max(140, Math.min(460, opensUp ? above : below)) + 'px';
  };
  picker.querySelector('.vacation-zone').textContent = zone;
  const closeMenus = () => {
    calendar.querySelectorAll('.vacation-select-control').forEach((control) => {
      control.querySelector('.vacation-select-menu').hidden = true;
      control.querySelector('.vacation-select').setAttribute('aria-expanded', 'false');
    });
  };
  const openMenu = (control) => {
    const menu = control.querySelector('.vacation-select-menu');
    closeMenus();
    menu.hidden = false;
    control.querySelector('.vacation-select').setAttribute('aria-expanded', 'true');
    const current = menu.querySelector('[aria-selected="true"]');
    menu.scrollTop = current.offsetTop - (menu.clientHeight - current.offsetHeight) / 2;
    current.focus();
  };
  const choosePeriod = (kind, value) => {
    month = kind === 'year' ? new Date(value, month.getMonth(), 1) : new Date(month.getFullYear(), value, 1);
    if (localDateParts(month).date.slice(0, 7) < today.slice(0, 7)) month = parseYMD(today);
    refresh();
    calendar.querySelector('.vacation-' + kind)?.focus({ preventScroll: true });
  };
  picker.addEventListener('click', (event) => {
    const option = event.target.closest('[data-vacation-choice]');
    if (option) {
      const kind = option.closest('.vacation-select-menu').getAttribute('aria-label').toLowerCase();
      choosePeriod(kind, Number(option.dataset.vacationChoice));
      return;
    }
    const select = event.target.closest('.vacation-select');
    if (select) {
      const control = select.closest('.vacation-select-control');
      if (control.querySelector('.vacation-select-menu').hidden) openMenu(control);
      else closeMenus();
      return;
    }
    closeMenus();
    if (event.target.closest('.vacation-trigger')) {
      if (!popup.hidden) close();
      else {
        month = parseYMD(selected || today);
        refresh();
        popup.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        positionPopup();
        const focusDay = selected || today;
        calendar.querySelector(`[data-due-pick="${focusDay}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.target.closest('.vacation-done')) {
      close();
      return;
    }
    const pick = event.target.closest('[data-due-pick]');
    const shift = event.target.closest('[data-due-month-shift]');
    const quick = event.target.closest('[data-pause-quick]');
    let focusSelector = '';
    if (pick) {
      selected = pick.dataset.duePick;
      month = parseYMD(selected);
      focusSelector = `[data-due-pick="${selected}"]`;
    } else if (shift) {
      month = new Date(month.getFullYear(), month.getMonth() + Number(shift.dataset.dueMonthShift), 1);
      focusSelector = `[data-due-month-shift="${shift.dataset.dueMonthShift}"]`;
    } else if (quick) {
      if (quick.dataset.pauseQuick === 'none') {
        selected = '';
        month = parseYMD(today);
      }
      else {
        const date = parseYMD(today);
        date.setDate(date.getDate() + Number(quick.dataset.pauseQuick));
        selected = localDateParts(date).date;
        month = date;
      }
    } else return;
    refresh();
    if (focusSelector) calendar.querySelector(focusSelector)?.focus({ preventScroll: true });
  });
  picker.addEventListener('focusout', (event) => {
    const control = event.target.closest('.vacation-select-control');
    if (control && !control.contains(event.relatedTarget)) closeMenus();
  });
  picker.addEventListener('keydown', (event) => {
    const control = event.target.closest('.vacation-select-control');
    const menu = control?.querySelector('.vacation-select-menu');
    if (menu && !menu.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenus();
        control.querySelector('.vacation-select').focus();
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const options = [...menu.querySelectorAll('[role="option"]:not(:disabled)')];
        const index = options.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        options[next].focus();
        return;
      }
    }
    if (event.target.closest('.vacation-select') && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      openMenu(control);
      return;
    }
    if (event.key === 'Escape' && !popup.hidden) {
      event.preventDefault();
      close();
    }
    const day = event.target.closest('[data-due-pick]');
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!day || !step) return;
    event.preventDefault();
    const next = parseYMD(day.dataset.duePick);
    next.setDate(next.getDate() + step);
    const key = localDateParts(next).date;
    if (key < today) return;
    month = next;
    refresh();
    calendar.querySelector(`[data-due-pick="${key}"]`)?.focus();
  });
  time.addEventListener('input', refresh);
  refresh();
  return () => {
    if (!selected) return '';
    const iso = vacationUntilISO(selected, time.value, zone);
    if (!iso || new Date(iso) <= new Date()) throw new Error('Choose a valid resume time in the future.');
    return iso;
  };
}

async function renderVacationSettings() {
  const main = `
    <h1 class="page-title">Vacation &amp; pause</h1>
    <p class="page-sub">Pause all outbound notifications while you're away.</p>
    <div class="card vacation-card">
      <div class="vacation-status"><span class="setting-icon violet" aria-hidden="true">${actionIconSVG('moon')}</span>
        <div><strong>Notification pause</strong><span>Manage delivery while you’re away</span></div>
        <span class="vacation-status-badge ${state.user.notifications_paused ? 'is-paused' : ''}">${state.user.notifications_paused ? 'Paused' : 'Active'}</span>
      </div>
      ${state.user.notifications_paused
        ? `<div class="vacation-actions"><button class="btn btn-primary" id="resume-all">Resume notifications</button></div>`
        : `<div class="vacation-actions">
          <div class="vacation-picker">
          <div class="vacation-picker-head"><strong>Resume on</strong></div>
          <div class="vacation-picker-anchor">
          <button type="button" class="vacation-trigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="vacation-popover">
            ${actionIconSVG('calendar')}<span class="vacation-selection">No end date</span>${actionIconSVG('chevron-down')}
          </button>
          <div class="vacation-popover" id="vacation-popover" role="dialog" aria-label="Choose resume date" hidden>
          <div class="vacation-quick" role="group" aria-label="Resume date shortcuts">
            <button type="button" data-pause-quick="none">No end date</button>
            <button type="button" data-pause-quick="1">Tomorrow</button>
            <button type="button" data-pause-quick="7">In a week</button>
          </div>
          <div class="vacation-calendar"></div>
          <div class="vacation-time" hidden><label for="pause-time">Resume time</label><input id="pause-time" type="time" value="09:00" required></div>
          <p class="vacation-hint">Times use <span class="vacation-zone"></span>. Leave no end date to resume manually.</p>
          <button type="button" class="btn btn-primary btn-sm vacation-done">Done</button>
          </div>
          </div>
          </div><button class="btn btn-primary" id="pause-all">Pause notifications</button>
        </div>
        <p class="vacation-help">Choose a resume date or leave it open until you return.</p>`}
    </div>
  `;
  document.getElementById('app').innerHTML = shellHTML('/settings/vacation', main);
  bindShell('/settings/vacation');
  const readUntil = bindVacationPicker();
  document.getElementById('resume-all')?.addEventListener('click', async () => {
    try {
      state.user = await API.post('/api/me/notifications/resume');
      showToast('Notifications resumed');
      renderVacationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('pause-all')?.addEventListener('click', async () => {
    const body = {};
    try {
      const until = readUntil();
      if (until) body.until = until;
      state.user = await API.post('/api/me/notifications/pause', body);
      showToast('Notifications paused');
      renderVacationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function renderPrivacySettings() {
  const enabled = !!state.user?.privacy_enabled;
  const main = `
    <h1 class="page-title">Privacy</h1>
    <p class="page-sub">One privacy password unlocks every hidden reminder.</p>
    <div class="card privacy-settings-card">
      <div class="privacy-settings-head"><span class="setting-icon green" aria-hidden="true">${actionIconSVG('lock')}</span>
        <div><strong>Privacy password</strong><span>${enabled ? 'Password set' : 'Not set'}</span></div>
      </div>
      ${enabled ? `
        <div class="field"><label for="privacy-current">Current privacy password</label><input id="privacy-current" type="password" autocomplete="off"></div>
        <div class="field"><label for="privacy-new">New privacy password</label><input id="privacy-new" type="password" autocomplete="new-password" placeholder="Min 8 characters"></div>
        <p class="privacy-hint">Unhide all reminders before removing the password. A forgotten password cannot be recovered.</p>
        <div class="settings-actions">
          <button class="btn btn-primary" id="privacy-save">Change privacy password</button>
          <button class="btn btn-danger" id="privacy-remove">Remove</button>
        </div>
      ` : `
        <div class="field"><label for="privacy-new">Privacy password</label><input id="privacy-new" type="password" autocomplete="new-password" placeholder="Min 8 characters"></div>
        <p class="privacy-hint">Needed to unhide reminders. A forgotten password cannot be recovered.</p>
        <div class="settings-actions"><button class="btn btn-primary" id="privacy-save">Set privacy password</button></div>
      `}
    </div>
  `;
  document.getElementById('app').innerHTML = shellHTML('/settings/privacy', main);
  bindShell('/settings/privacy');
  document.getElementById('privacy-save')?.addEventListener('click', async () => {
    const body = { new_password: document.getElementById('privacy-new').value };
    const cur = document.getElementById('privacy-current')?.value;
    if (cur) body.current_password = cur;
    try {
      await API.post('/api/me/privacy', body);
      state.user = await API.get('/api/me');
      showToast(enabled ? 'Privacy password changed' : 'Privacy password set');
      renderPrivacySettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('privacy-remove')?.addEventListener('click', () => {
    promptPrivacyPassword({
      title: 'Remove privacy password',
      message: 'Hidden reminders must be unhidden first. Enter the privacy password to remove it.',
      submitLabel: 'Remove',
    }, async (pw) => {
      try {
        await API.delete('/api/me/privacy', { password: pw });
        state.user = await API.get('/api/me');
        closeDrawer();
        showToast('Privacy password removed');
        renderPrivacySettings();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ---------------------------------------------------------------- reminder drawers

function listPickerHTML(lists, selectedID) {
  if (!lists.length) return '';
  return `
    <div class="field">
      <span class="form-label-icon" style="margin-bottom:8px">${actionIconSVG('list')}List</span>
      ${chipGroupHTML('r-list', [['', 'None'], ...lists.map((l) => [l.id, l.name])], selectedID || '', 'due-chips')}
    </div>`;
}

async function fetchUserLists() {
  try {
    const data = await API.get('/api/lists');
    return data.lists || [];
  } catch {
    return [];
  }
}

function subtasksSectionHTML(subtasks) {
  const rows = subtasks.map((st) => `
    <label class="subtask-row">
      <input type="checkbox" data-subtask="${escapeHTML(st.id)}" ${st.done ? 'checked' : ''}>
      <span class="${st.done ? 'is-done' : ''}">${escapeHTML(st.title)}</span>
    </label>`).join('');
  return `
    <div class="sec-head" style="margin-top:20px"><h2>Subtasks</h2><span class="sec-count">${subtasks.filter((s) => s.done).length}/${subtasks.length}</span></div>
    ${rows || '<p class="page-sub" style="margin:0 0 8px">No subtasks yet.</p>'}
    <div class="list-tools-search" style="margin-bottom:0">
      ${actionIconSVG('plus')}
      <input id="st-new" type="text" placeholder="Add a subtask…" aria-label="New subtask">
      <button class="btn btn-sm" type="button" id="st-add">Add</button>
    </div>`;
}

function commentsSectionHTML(comments) {
  const rows = comments.map((c) => `
    <div class="comment-row">
      <div class="comment-body">${escapeHTML(c.body)}</div>
      <div class="comment-when">${escapeHTML(new Date(c.created_at).toLocaleString())}</div>
    </div>`).join('');
  return `
    <div class="sec-head" style="margin-top:20px"><h2>Notes</h2><span class="sec-count">${comments.length}</span></div>
    ${rows || '<p class="page-sub" style="margin:0 0 8px">No notes yet.</p>'}
    <div class="list-tools-search" style="margin-bottom:0">
      ${actionIconSVG('align-left')}
      <input id="cm-new" type="text" placeholder="Add a note…" aria-label="New note">
      <button class="btn btn-sm" type="button" id="cm-add">Post</button>
    </div>`;
}

// Wire the subtask/comment sections inside an open edit drawer.
function bindDrawerExtras(drawer, id) {
  drawer.querySelectorAll('[data-subtask]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      try {
        await API.patch(`/api/reminders/${id}/subtasks/${cb.dataset.subtask}`, { done: cb.checked });
        cb.closest('label').querySelector('span').classList.toggle('is-done', cb.checked);
      } catch (err) {
        cb.checked = !cb.checked;
        showToast(err.message, 'error');
      }
    });
  });
  const addSubtask = async () => {
    const input = drawer.querySelector('#st-new');
    const title = input?.value.trim();
    if (!title) return;
    try {
      await API.post(`/api/reminders/${id}/subtasks`, { title });
      showToast('Subtask added');
      openReminderDrawer(id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  drawer.querySelector('#st-add')?.addEventListener('click', addSubtask);
  drawer.querySelector('#st-new')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addSubtask(); } });

  const addComment = async () => {
    const input = drawer.querySelector('#cm-new');
    const body = input?.value.trim();
    if (!body) return;
    try {
      await API.post(`/api/reminders/${id}/comments`, { body });
      showToast('Note added');
      openReminderDrawer(id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  drawer.querySelector('#cm-add')?.addEventListener('click', addComment);
  drawer.querySelector('#cm-new')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addComment(); } });
}

function reminderFormFields({ title, description, due, recurrence, priority }) {
  return `
    <div class="field">
      <label for="r-title"><span class="form-label-icon">${actionIconSVG('type')}Title</span></label>
      <input id="r-title" value="${escapeHTML(title || '')}" required>
    </div>
    <div class="field">
      <label for="r-desc"><span class="form-label-icon">${actionIconSVG('align-left')}Notes <span style="text-transform:none;font-weight:400;letter-spacing:0">(optional)</span></span></label>
      <textarea id="r-desc" rows="2" placeholder="Add details…">${escapeHTML(description || '')}</textarea>
    </div>
    ${dueFieldsHTML(due)}
    <div class="two-col">
      ${repeatFieldsHTML(recurrence || '')}
      ${priorityFieldsHTML(priority || 'normal')}
    </div>`;
}

function bindReminderForm(drawer) {
  bindDueFields(drawer);
  bindChoiceControls(drawer);
  drawer.querySelector('#r-hidden')?.addEventListener('change', (e) => {
    const wrap = drawer.querySelector('#r-privacy-pw-wrap');
    if (wrap) wrap.style.display = e.target.checked ? '' : 'none';
  });
}

async function openCreateDrawer(defaultDate) {
  const defaultDue = defaultDate
    ? new Date(defaultDate)
    : new Date();
  if (!defaultDate) defaultDue.setHours(defaultDue.getHours() + 1, 0, 0, 0);
  else defaultDue.setHours(9, 0, 0, 0);
  const lists = await fetchUserLists();
  const drawer = openDrawer('New reminder', `
    ${reminderFormFields({ due: defaultDue })}
    ${listPickerHTML(lists, '')}
    ${privacyFieldsHTML(state.user?.privacy_enabled)}
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-primary" id="save-reminder">Save reminder</button>`);
  bindReminderForm(drawer);
  drawer.querySelector('#save-reminder').addEventListener('click', async () => {
    const title = document.getElementById('r-title').value.trim();
    const dueLocal = readDueLocal(drawer);
    if (!title || !dueLocal) {
      showToast('Title and due date required', 'error');
      return;
    }
    const body = {
      title,
      description: document.getElementById('r-desc').value,
      due_at: new Date(dueLocal).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      priority: document.getElementById('r-priority').value,
      recurrence: readRepeat(drawer),
    };
    const listId = document.getElementById('r-list')?.value;
    if (listId) body.list_id = listId;
    appendPrivacyToBody(drawer, body);
    try {
      await API.post('/api/reminders', body);
      closeDrawer();
      showToast('Reminder created');
      const route = location.hash.replace('#', '') || '/today';
      renderApp(route);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function openReminderDrawer(id) {
  let reminder;
  let lists = [];
  let subtasks = [];
  let comments = [];
  try {
    [reminder, lists] = await Promise.all([
      API.get(`/api/reminders/${id}`),
      fetchUserLists(),
    ]);
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }
  // A hidden reminder only opens after unlocking; subtasks and comments are
  // locked server-side until then.
  if (reminder.hidden) {
    const cached = state.revealedData.get(id);
    const full = cached || await promptUnlockReminder(id, 'Enter your privacy password to edit this hidden reminder.');
    if (!full) return;
    reminder = full;
  }
  try {
    [subtasks, comments] = await Promise.all([
      API.get(`/api/reminders/${id}/subtasks`).then((d) => d.subtasks || []).catch(() => []),
      API.get(`/api/reminders/${id}/comments`).then((d) => d.comments || []).catch(() => []),
    ]);
  } catch {
    subtasks = [];
    comments = [];
  }
  const due = new Date(reminder.due_at);
  const privacySection = reminder.hidden
    ? `<div class="privacy-banner">
        <span>${iconHTML('lock')}Hidden — masked until unlocked</span>
        <button type="button" class="btn btn-sm" id="unhide-from-drawer">Unhide</button>
      </div>`
    : privacyFieldsHTML(state.user?.privacy_enabled);
  const drawer = openDrawer('Edit reminder', `
    ${reminderFormFields({
      title: reminder.title,
      description: reminder.description,
      due,
      recurrence: reminder.recurrence,
      priority: reminder.priority,
    })}
    ${listPickerHTML(lists, reminder.list_id)}
    ${privacySection}
    <dl class="detail-list">
      <dt>Status</dt><dd>${escapeHTML(reminder.status)}</dd>
      <dt>Created</dt><dd>${escapeHTML(new Date(reminder.created_at).toLocaleDateString())}</dd>
    </dl>
    ${subtasksSectionHTML(subtasks)}
    ${commentsSectionHTML(comments)}
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-primary" id="save-reminder">Save changes</button>`);
  bindReminderForm(drawer);
  bindDrawerExtras(drawer, id);
  drawer.querySelector('#unhide-from-drawer')?.addEventListener('click', () => {
    unhideReminder(id, () => renderApp(location.hash.replace('#', '') || '/today'));
    return;
  });
  drawer.querySelector('#save-reminder').addEventListener('click', async () => {
    const title = document.getElementById('r-title').value.trim();
    const dueLocal = readDueLocal(drawer);
    if (!title || !dueLocal) {
      showToast('Title and due date required', 'error');
      return;
    }
    const body = {
      title,
      description: document.getElementById('r-desc').value,
      due_at: new Date(dueLocal).toISOString(),
      timezone: reminder.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      priority: document.getElementById('r-priority').value,
      recurrence: readRepeat(drawer),
    };
    const listId = document.getElementById('r-list')?.value;
    if (listId) body.list_id = listId;
    appendPrivacyToBody(drawer, body);
    try {
      await API.patch(`/api/reminders/${id}`, body);
      state.revealed.delete(id);
      state.revealedData.delete(id);
      closeDrawer();
      showToast('Reminder updated');
      const route = location.hash.replace('#', '') || '/today';
      renderApp(route);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

window.openReminderDrawer = openReminderDrawer;

// ---------------------------------------------------------------- dedicated new-reminder page

function openCreatePage(defaultDate) {
  const q = defaultDate ? `?date=${encodeURIComponent(defaultDate.toISOString())}` : '';
  location.hash = `#/reminders/new${q}`;
  if ((location.hash.replace('#', '') || '/today').startsWith('/reminders/new')) renderApp('/reminders/new');
}

function compactReminderFields(due, lists) {
  const parts = localDateParts(due);
  return `
    <div class="field"><label for="r-title">What’s the reminder?</label>
      <input id="r-title" placeholder="e.g. Renew insurance" required></div>
    <div class="field"><label for="r-desc">Notes <span class="compact-optional">· optional</span></label>
      <textarea id="r-desc" rows="2" placeholder="Add details…"></textarea></div>
    <fieldset class="due-fields compact-schedule">
      <legend>Schedule</legend>
      <div class="compact-date-row">
        <div><span class="compact-label" id="compact-date-label">Date</span>
          <details class="compact-date-picker">
            <summary aria-labelledby="compact-date-label compact-date-text">
              <span id="compact-date-text"></span>${actionIconSVG('chevron-down')}
            </summary>
            <div class="compact-calendar">
              ${dueCalendarHTML(parts.date, due)}
              <input id="r-due-date" type="hidden" value="${parts.date}">
            </div>
          </details>
        </div>
        <div><label for="r-due-time">Time</label>
          <input id="r-due-time" type="time" value="${parts.time}" required step="60"></div>
      </div>
      <div class="compact-quick" role="group" aria-label="Quick dates">
        <button type="button" data-due-date="0">Today</button>
        <button type="button" data-due-date="1">Tomorrow</button>
        <button type="button" data-due-date="7">In a week</button>
      </div>
    </fieldset>
    <div class="compact-options">
      <div class="field"><label for="r-repeat">Repeat</label>
        <select id="r-repeat">${REPEAT_OPTIONS.map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></div>
      <div class="field"><label for="r-priority">Priority</label>
        <select id="r-priority">${PRIORITIES.map((p) => `<option value="${p}" ${p === 'normal' ? 'selected' : ''}>${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label for="r-list">List <span class="compact-optional">· optional</span></label>
      <select id="r-list"><option value="">No list</option>${lists.map((l) => `<option value="${escapeHTML(l.id)}">${escapeHTML(l.name)}</option>`).join('')}</select></div>
  `;
}

function bindCompactReminder(form) {
  const picker = form.querySelector('.compact-date-picker');
  const date = form.querySelector('#r-due-date');
  const update = () => {
    form.querySelector('#compact-date-text').textContent = parseYMD(date.value).toLocaleDateString(undefined,
      { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    form.querySelectorAll('[data-due-date]').forEach((button) => {
      const day = new Date();
      day.setDate(day.getDate() + Number(button.dataset.dueDate));
      button.setAttribute('aria-pressed', String(localDateParts(day).date === date.value));
    });
  };
  form.addEventListener('click', (event) => {
    if (event.target.closest('[data-due-pick]')) {
      picker.open = false;
      picker.querySelector('summary').focus();
    } else if (!picker.contains(event.target)) picker.open = false;
    update();
  });
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && picker.open) {
      event.preventDefault();
      picker.open = false;
      picker.querySelector('summary').focus();
    }
  });
  update();
}

async function renderNewReminderPage(route) {
  const q = new URLSearchParams((route.split('?')[1] || ''));
  const dateParam = q.get('date');
  const defaultDue = dateParam ? new Date(dateParam) : new Date();
  if (!dateParam) defaultDue.setHours(defaultDue.getHours() + 1, 0, 0, 0);
  else defaultDue.setHours(9, 0, 0, 0);

  const lists = await fetchUserLists();
  const handoffTitle = sessionStorage.getItem('drInstaTitle') || '';
  sessionStorage.removeItem('drInstaTitle');

  const main = `
    <div class="new-reminder-page">
    <a class="crumb-back" href="#/reminders">${actionIconSVG('arrow-left')}Back to reminders</a>
    <div class="panel-card compact-reminder-card">
      <div class="compact-reminder-head"><span class="setting-icon warm" aria-hidden="true">${actionIconSVG('plus')}</span>
        <div><h1 class="page-title">New reminder</h1><p class="page-sub">Set a time and add the details you need.</p></div>
      </div>
      <form id="new-reminder-form">
        <div class="compact-reminder-body">${compactReminderFields(defaultDue, lists)}
        <input type="hidden" id="r-title-handoff" value="${escapeHTML(handoffTitle)}">
        ${privacyFieldsHTML(state.user?.privacy_enabled)}
        </div>
        <div class="pagefoot">
          <button type="button" class="btn" id="cancel-new-reminder">Cancel</button>
          <button type="submit" class="btn btn-primary btn-with-icon" id="save-reminder-page">${actionIconSVG('check')}<span class="btn-label">Save reminder</span></button>
        </div>
      </form>
    </div></div>`;
  document.getElementById('app').innerHTML = shellHTML('/reminders', main);
  bindShell('/reminders');

  const form = document.getElementById('new-reminder-form');
  const titleInput = form.querySelector('#r-title');
  if (handoffTitle && !titleInput.value) {
    titleInput.value = handoffTitle;
    form.querySelector('#r-desc')?.focus();
  } else {
    titleInput.focus();
  }
  bindReminderForm(form);
  bindCompactReminder(form);
  form.querySelector('#cancel-new-reminder').addEventListener('click', () => { location.hash = '#/reminders'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = titleInput.value.trim();
    const dueLocal = readDueLocal(form);
    if (!title || !dueLocal) {
      showToast('Title and due date required', 'error');
      return;
    }
    const body = {
      title,
      description: form.querySelector('#r-desc').value,
      due_at: new Date(dueLocal).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      priority: form.querySelector('#r-priority').value,
      recurrence: readRepeat(form),
    };
    const listId = form.querySelector('#r-list')?.value;
    if (listId) body.list_id = listId;
    appendPrivacyToBody(form, body);
    const saveBtn = form.querySelector('#save-reminder-page');
    saveBtn.disabled = true;
    try {
      await API.post('/api/reminders', body);
      showToast('Reminder created');
      location.hash = '#/reminders';
    } catch (err) {
      showToast(err.message, 'error');
      saveBtn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- insta reminder (quick add)

function closeInstaModal() {
  document.querySelector('.modal-backdrop')?.remove();
}

function openInstaModal() {
  closeInstaModal();
  const now = new Date();
  const in1h = new Date(now.getTime() + 3600 * 1000);
  const tonight = new Date(now); tonight.setHours(21, 0, 0, 0);
  if (tonight <= now) tonight.setDate(tonight.getDate() + 1);
  const tomorrow9 = new Date(now); tomorrow9.setDate(tomorrow9.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0);
  const hhmm = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const presets = [
    { key: '1h', label: 'In 1 hour', sub: hhmm(in1h) + ' today', at: in1h },
    { key: 'tonight', label: 'Tonight', sub: '21:00 today', at: tonight },
    { key: 'tomorrow', label: 'Tomorrow AM', sub: '9:00 tomorrow', at: tomorrow9 },
    { key: 'custom', label: 'Pick date…', sub: 'custom', at: null },
  ];
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="Insta reminder">
      <div class="modal-head">
        <span class="zap-chip">${actionIconSVG('zap')}</span>
        <h3>Insta reminder</h3>
        <button type="button" class="icon-btn" id="insta-close" aria-label="Close">${actionIconSVG('x')}</button>
      </div>
      <p class="modal-sub">Just the essentials — pick a when and go.</p>
      <div class="field">
        <label for="insta-title"><span class="form-label-icon">${actionIconSVG('type')}What?</span></label>
        <input id="insta-title" placeholder="Call the bank…" autocomplete="off">
      </div>
      <div class="field">
        <label><span class="form-label-icon">${actionIconSVG('clock')}When?</span></label>
        <div class="when-grid" role="group" aria-label="Quick times">
          ${presets.map((p, i) => `<button type="button" class="when-chip${i === 0 ? ' on' : ''}" data-at="${p.at ? p.at.toISOString() : ''}">
            <b>${p.label}</b><span>${p.sub}</span></button>`).join('')}
        </div>
        <input type="datetime-local" id="insta-custom" class="insta-custom" hidden aria-label="Custom date and time">
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary btn-with-icon" id="insta-save" style="flex:1">${actionIconSVG('bell-ring')}<span class="btn-label">Remind me</span></button>
      </div>
      <div class="modal-foot">
        <a href="#/reminders/new" id="insta-full">Need more details? Full form →</a>
        <span class="modal-note">defaults: no repeat · normal</span>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  let chosen = presets[0].at ? presets[0].at.toISOString() : '';
  backdrop.querySelectorAll('.when-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      backdrop.querySelectorAll('.when-chip').forEach((c) => c.classList.remove('on'));
      chip.classList.add('on');
      chosen = chip.dataset.at || '';
      backdrop.querySelector('#insta-custom').hidden = chip.dataset.at !== '';
    });
  });
  const customInput = backdrop.querySelector('#insta-custom');
  customInput.addEventListener('change', () => {
    if (customInput.value) chosen = new Date(customInput.value).toISOString();
  });
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeInstaModal(); });
  backdrop.querySelector('#insta-close').addEventListener('click', closeInstaModal);
  backdrop.querySelector('#insta-full').addEventListener('click', () => {
    const t = backdrop.querySelector('#insta-title').value.trim();
    if (t) sessionStorage.setItem('drInstaTitle', t);
    closeInstaModal();
    location.hash = '#/reminders/new';
    renderApp('/reminders/new');
  });
  const titleInput = backdrop.querySelector('#insta-title');
  titleInput.focus();
  titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); backdrop.querySelector('#insta-save').click(); } });

  backdrop.querySelector('#insta-save').addEventListener('click', async () => {
    const title = titleInput.value.trim();
    if (!title) { showToast('Give it a name', 'error'); titleInput.focus(); return; }
    if (!chosen) { showToast('Pick a when', 'error'); return; }
    const btn = backdrop.querySelector('#insta-save');
    btn.disabled = true;
    try {
      await API.post('/api/reminders', {
        title,
        due_at: chosen,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        priority: 'normal',
      });
      closeInstaModal();
      showToast('Reminder created');
      const route = location.hash.replace('#', '') || '/today';
      renderApp(route);
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
    }
  });
}
window.openInstaModal = openInstaModal;

// ---------------------------------------------------------------- admin panel

const adminState = { tab: 'users', users: [], stats: null, settings: null, query: '', sort: 'created' };
const adminLogState = { q: '', status: '', channel: '', kind: '', from: '', to: '',
  sort: 'created_at', order: 'desc', limit: 25, page: 1 };
let adminLogRequest = 0;
let adminLogSearchTimer;

async function loadAdmin() {
  const [stats, users] = await Promise.all([
    API.get('/api/admin/stats'),
    API.get('/api/admin/users'),
  ]);
  adminState.stats = stats;
  adminState.users = users.users || [];
}

function adminVisibleUsers() {
  const q = adminState.query.trim().toLowerCase();
  const rows = q
    ? adminState.users.filter((u) =>
        (u.email || '').toLowerCase().includes(q) || (u.display_name || '').toLowerCase().includes(q))
    : adminState.users.slice();
  const by = {
    created: (a, b) => new Date(a.created_at) - new Date(b.created_at),
    email: (a, b) => (a.email || '').localeCompare(b.email || ''),
    reminders: (a, b) => b.stats.total - a.stats.total,
    overdue: (a, b) => b.stats.overdue - a.stats.overdue,
  };
  return rows.sort(by[adminState.sort] || by.created);
}

function adminUserRow(u) {
  const self = u.id === state.user.id;
  const admin = u.role === 'admin';
  const actions = [];
  if (admin) {
    actions.push(`<button class="btn btn-sm" data-admin="demote" data-id="${u.id}"${u.pinned_admin ? ' disabled title="Pinned by ADMIN_EMAILS"' : ''}>Demote</button>`);
  } else {
    actions.push(`<button class="btn btn-sm" data-admin="promote" data-id="${u.id}">Make admin</button>`);
  }
  actions.push(u.notifications_paused
    ? `<button class="btn btn-sm" data-admin="resume" data-id="${u.id}">Resume</button>`
    : `<button class="btn btn-sm" data-admin="pause" data-id="${u.id}">Pause</button>`);
  if (!self) {
    actions.push(`<button class="btn btn-sm btn-danger" data-admin="delete" data-id="${u.id}">Delete</button>`);
  }

  return `
    <tr>
      <td class="admin-identity">
        <div class="admin-user">
          <strong>${escapeHTML(u.display_name || '—')}</strong>
          <span>${escapeHTML(u.email)}</span>
        </div>
        <div class="admin-tags">
          ${admin ? '<span class="badge badge-admin">Admin</span>' : ''}
          ${u.pinned_admin ? '<span class="badge badge-pinned">Pinned</span>' : ''}
          ${self ? '<span class="badge">You</span>' : ''}
          ${u.notifications_paused ? '<span class="badge badge-paused">Paused</span>' : ''}
        </div>
      </td>
      <td class="admin-num" data-label="All">${u.stats.total}</td>
      <td class="admin-num" data-label="Open">${u.stats.scheduled}</td>
      <td class="admin-num${u.stats.overdue ? ' is-danger' : ''}" data-label="Overdue">${u.stats.overdue}</td>
      <td class="admin-num" data-label="Done">${u.stats.done}</td>
      <td class="admin-when" data-label="Next due">${u.next_due_at ? formatDue(u.next_due_at, u.timezone) : '—'}</td>
      <td class="admin-when" data-label="Joined">${new Date(u.created_at).toLocaleDateString()}</td>
      <td class="admin-action-cell"><div class="admin-actions">${actions.join('')}</div></td>
    </tr>
  `;
}

const ADMIN_TABS = [
  ['users', 'Users'],
  ['delivery', 'Delivery'],
  ['templates', 'Templates'],
];

function adminTabsHTML() {
  return `<div class="admin-tabs" role="group" aria-label="Admin sections">${ADMIN_TABS.map(([id, label]) =>
    `<button class="${adminState.tab === id ? 'active' : ''}" aria-pressed="${adminState.tab === id}" data-admin-tab="${id}">${label}</button>`
  ).join('')}</div>`;
}

function bindAdminTabs() {
  document.querySelectorAll('[data-admin-tab]').forEach((b) => {
    b.addEventListener('click', () => {
      adminState.tab = b.dataset.adminTab;
      renderAdmin();
    });
  });
}

// adminShell renders the page frame so every tab shares one layout and one
// error path.
function adminShell(bodyHTML, sub) {
  document.getElementById('app').innerHTML = shellHTML('/admin', `
    <div class="admin-page">
    <div class="admin-page-head"><span class="setting-icon warm" aria-hidden="true">${actionIconSVG('shield')}</span>
      <div><h1 class="page-title">Admin</h1><p class="page-sub">${escapeHTML(sub)}</p></div>
    </div>
    ${adminTabsHTML()}
    ${bodyHTML}
    </div>
  `);
  bindShell('/admin');
  bindAdminTabs();
}

async function renderAdmin() {
  switch (adminState.tab) {
    case 'delivery': return renderAdminDelivery();
    case 'templates': return renderAdminTemplates();
    default: return renderAdminUsers();
  }
}

async function renderAdminUsers() {
  try {
    await loadAdmin();
  } catch (err) {
    document.getElementById('app').innerHTML = shellHTML('/admin',
      `<h1 class="page-title">Admin</h1>${emptyState('Could not load the panel', escapeHTML(err.message), '', 'warn')}`);
    bindShell('/admin');
    return;
  }

  const s = adminState.stats;
  const rows = adminVisibleUsers();
  const main = `
    <section class="admin-overview" aria-label="Instance overview">
      ${[['Users', s.users], ['Admins', s.admins], ['Reminders', s.reminders],
        ['Open', s.reminders_open], ['Overdue', s.reminders_overdue], ['Sessions', s.active_sessions]]
        .map(([label, value]) => `<div class="admin-metric ${label === 'Overdue' && value ? 'is-alert' : ''}">
          <span>${label}</span><strong>${value}</strong></div>`).join('')}
    </section>
    <section class="admin-users-section">
    <div class="admin-section-head"><div><h2>Users</h2>
      <p>Manage access and notification status.</p></div>
      <span class="admin-count">${rows.length} of ${adminState.users.length}</span>
    </div>

    <div class="admin-toolbar">
      <input id="admin-search" type="search" placeholder="Search name or email"
             value="${escapeHTML(adminState.query)}" aria-label="Search users">
      <select id="admin-sort" aria-label="Sort users">
        <option value="created"${adminState.sort === 'created' ? ' selected' : ''}>Oldest first</option>
        <option value="email"${adminState.sort === 'email' ? ' selected' : ''}>Email A–Z</option>
        <option value="reminders"${adminState.sort === 'reminders' ? ' selected' : ''}>Most reminders</option>
        <option value="overdue"${adminState.sort === 'overdue' ? ' selected' : ''}>Most overdue</option>
      </select>
    </div>

    <p class="admin-privacy">${actionIconSVG('lock')} Reminder titles and descriptions are private. Only counts are shown.</p>

    <div class="admin-user-results">
    <div class="admin-table-wrap" ${rows.length ? '' : 'hidden'}>
      <table class="admin-table admin-user-table">
        <thead>
          <tr>
            <th>User</th><th class="admin-num">All</th><th class="admin-num">Open</th>
            <th class="admin-num">Overdue</th><th class="admin-num">Done</th>
            <th>Next due</th><th>Joined</th><th></th>
          </tr>
        </thead>
        <tbody>${rows.map(adminUserRow).join('')}</tbody>
      </table>
    </div>
    <div class="admin-no-results" ${rows.length ? 'hidden' : ''}>${emptyState('No matching users', 'Try a different search.', '', 'search')}</div>
    </div>
    </section>
  `;

  adminShell(main, 'Instance overview and user management');
  bindAdminActions();
}

function bindAdminActions() {
  const search = document.getElementById('admin-search');
  search?.addEventListener('input', () => {
    adminState.query = search.value;
    // Re-render from cached data; no refetch while typing.
    renderAdminRowsOnly();
  });
  document.getElementById('admin-sort')?.addEventListener('change', (e) => {
    adminState.sort = e.target.value;
    renderAdminRowsOnly();
  });

  bindAdminRowActions();
}

function bindAdminRowActions() {
  document.querySelectorAll('[data-admin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const user = adminState.users.find((u) => u.id === id);
      if (!user) return;
      switch (btn.dataset.admin) {
        case 'promote': return adminSetRole(user, 'admin');
        case 'demote': return adminSetRole(user, 'user');
        case 'pause': return adminPause(user);
        case 'resume': return adminAct(user, () => API.post(`/api/admin/users/${user.id}/notifications/resume`), 'Notifications resumed');
        case 'delete': return adminConfirmDelete(user);
      }
    });
  });
}

// Redraw just the table body and count, keeping focus in the search box.
function renderAdminRowsOnly() {
  const rows = adminVisibleUsers();
  const body = document.querySelector('.admin-table tbody');
  const count = document.querySelector('.admin-count');
  if (count) count.textContent = `${rows.length} of ${adminState.users.length}`;
  if (body) {
    body.innerHTML = rows.map(adminUserRow).join('');
    document.querySelector('.admin-user-results .admin-table-wrap').hidden = rows.length === 0;
    document.querySelector('.admin-no-results').hidden = rows.length !== 0;
    bindAdminRowActions();
  } else {
    renderAdminUsers();
  }
}

async function adminAct(user, fn, successMessage) {
  try {
    await fn();
    showToast(successMessage);
    await renderAdminUsers();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function adminSetRole(user, role) {
  try {
    const res = await API.post(`/api/admin/users/${user.id}/role`, { role });
    showToast(`${user.email} is now ${role}`);
    if (res.demoted_self) {
      // The panel is gone for this session; refresh identity and leave.
      state.user = await API.get('/api/me');
      location.hash = '#/today';
      return renderToday();
    }
    await renderAdminUsers();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function adminPause(user) {
  const drawer = openDrawer('Pause notifications', `
    <p style="margin-top:0;color:var(--text-2)">Pausing all outbound notifications for <strong>${escapeHTML(user.email)}</strong>.</p>
    <div class="field"><label for="admin-pause-until">Resume on (optional)</label><input id="admin-pause-until" type="datetime-local"></div>
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-primary" id="admin-pause-go">Pause</button>`);
  drawer.querySelector('#admin-pause-go').addEventListener('click', async () => {
    const raw = document.getElementById('admin-pause-until').value;
    const body = {};
    if (raw) body.until = new Date(raw).toISOString();
    try {
      await API.post(`/api/admin/users/${user.id}/notifications/pause`, body);
      closeDrawer();
      showToast('Notifications paused');
      await renderAdminUsers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// Deleting a user also deletes their reminders and cannot be undone, so this
// asks for the address to be typed rather than relying on a one-click confirm.
function adminConfirmDelete(user) {
  const drawer = openDrawer('Delete user', `
    <p style="margin-top:0">This permanently deletes <strong>${escapeHTML(user.email)}</strong>,
    their <strong>${user.stats.total}</strong> reminder(s) and all their sessions.</p>
    <p style="color:var(--danger)">This cannot be undone and there are no backups.</p>
    <div class="field">
      <label for="admin-delete-confirm">Type the email address to confirm</label>
      <input id="admin-delete-confirm" autocomplete="off" placeholder="${escapeHTML(user.email)}">
    </div>
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-danger" id="admin-delete-go" disabled>Delete permanently</button>`);

  const input = drawer.querySelector('#admin-delete-confirm');
  const go = drawer.querySelector('#admin-delete-go');
  input.addEventListener('input', () => {
    go.disabled = input.value.trim().toLowerCase() !== user.email.toLowerCase();
  });
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    go.disabled = true;
    try {
      await API.delete(`/api/admin/users/${user.id}`);
      closeDrawer();
      showToast(`Deleted ${user.email}`);
      await renderAdminUsers();
    } catch (err) {
      go.disabled = false;
      showToast(err.message, 'error');
    }
  });
}

// -------------------------------------------------- notification settings

const ADVANCE_CHOICES = [
  [0, 'Only at the due time'],
  [15, '15 minutes before'],
  [60, '1 hour before'],
  [180, '3 hours before'],
  [720, '12 hours before'],
  [1440, '1 day before'],
  [10080, '1 week before'],
];

async function renderNotificationSettings() {
  let cfg;
  try {
    cfg = await API.get('/api/me/notify');
  } catch (err) {
    document.getElementById('app').innerHTML = shellHTML('/settings',
      `<h1 class="page-title">Notifications</h1>${emptyState('Could not load settings', escapeHTML(err.message), '', 'warn')}`);
    bindShell('/settings');
    return;
  }

  const emailReady = cfg.channels.email_configured;
  const tgReady = cfg.channels.telegram_configured;

  const main = `
    <h1 class="page-title">Notifications</h1>
    <p class="page-sub">Choose how Day Remind reaches you.</p>

    <div class="card channel-card" style="margin-top:16px">
      <div class="channel-head">
        <div class="channel-title">
          <span class="channel-ico ico-mail">${actionIconSVG('mail')}</span>
          <div>
            <h3>Email</h3>
            <p>Delivered over SMTP · instance server</p>
          </div>
        </div>
        ${emailReady ? '<span class="badge badge-ok">Configured</span>' : ''}
        ${switchHTML('email-enabled', cfg.email_enabled, 'Email enabled', !emailReady)}
      </div>
      ${emailReady ? `
        <div class="channel-body">
          <span class="channel-lbl">Send to</span>
          <input id="email-address" type="email" style="flex:1 1 200px" value="${escapeHTML(cfg.email_address || '')}" autocomplete="email" aria-label="Email address">
        </div>` : `<p class="channel-warn" style="margin-top:12px">Not configured on this server — set <code>SMTP_HOST</code> and <code>SMTP_FROM</code>.</p>`}
    </div>

    <div class="card channel-card">
      <div class="channel-head">
        <div class="channel-title">
          <span class="channel-ico ico-tg">${actionIconSVG('send')}</span>
          <div>
            <h3>Telegram</h3>
            <p>${cfg.telegram_linked ? 'This account is linked to a chat.' : 'Link a chat to receive reminders there.'}</p>
          </div>
        </div>
        ${cfg.telegram_linked ? '<span class="badge badge-ok">Linked</span>' : ''}
        ${switchHTML('tg-enabled', cfg.telegram_enabled, 'Telegram enabled', !(tgReady && cfg.telegram_linked))}
      </div>
      ${!tgReady
        ? `<p class="channel-warn" style="margin-top:12px">Not configured on this server — set <code>TELEGRAM_BOT_TOKEN</code>.</p>`
        : cfg.telegram_linked
          ? `<div class="channel-actions" style="margin-top:12px">
               <button class="btn btn-sm" id="tg-unlink">Unlink this chat</button>
             </div>`
          : `<div class="channel-actions" style="margin-top:12px">
               <button class="btn btn-sm btn-primary" id="tg-link">Get link code</button>
             </div>
             <div id="tg-link-out"></div>`}
    </div>

    <div class="card channel-card">
      <div class="channel-head">
        <div class="channel-title">
          <span class="channel-ico ico-clock">${actionIconSVG('alarm-clock')}</span>
          <div>
            <h3>Advance warning</h3>
            <p>An extra heads-up before each reminder is due.</p>
          </div>
        </div>
      </div>
      <div class="channel-body">
        <span class="channel-lbl">Warn me</span>
        <select id="advance-minutes" aria-label="Advance warning">
          ${ADVANCE_CHOICES.map(([v, label]) =>
            `<option value="${v}" ${cfg.advance_minutes === v ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </div>
    </div>

    <details class="card channel-card own-server" ${cfg.own_smtp.enabled ? 'open' : ''}>
      <summary><h3>Use my own mail server</h3></summary>
      <p class="channel-sub">Send your reminders through your own SMTP server instead of the instance's.
        Your password is encrypted before it is stored, but whoever runs this server can decrypt it.</p>
      <label class="channel-lbl" style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        ${switchHTML('u-smtp-enabled', cfg.own_smtp.enabled, 'Use my server')}
        Use my server
      </label>
      <div class="form-grid">
        <div class="field"><label for="u-smtp-host">Host</label>
          <input id="u-smtp-host" value="${escapeHTML(cfg.own_smtp.host || '')}" placeholder="smtp.example.com"></div>
        <div class="field"><label for="u-smtp-port">Port</label>
          <input id="u-smtp-port" type="number" value="${cfg.own_smtp.port || 587}"></div>
        <div class="field"><label for="u-smtp-user">Username</label>
          <input id="u-smtp-user" value="${escapeHTML(cfg.own_smtp.username || '')}" autocomplete="off"></div>
        <div class="field">
          <label for="u-smtp-pass">Password ${cfg.own_smtp.password_set ? '<span class="cred-ok">stored</span>' : '<span class="cred-none">not set</span>'}</label>
          <input id="u-smtp-pass" type="password" autocomplete="new-password"
                 placeholder="${cfg.own_smtp.password_set ? 'Leave blank to keep it' : ''}"></div>
        <div class="field"><label for="u-smtp-from">From address</label>
          <input id="u-smtp-from" type="email" value="${escapeHTML(cfg.own_smtp.from || '')}"></div>
        <div class="field"><label for="u-smtp-tls">Encryption</label>
          <select id="u-smtp-tls">${TLS_MODES.map(([v, l]) =>
            `<option value="${v}"${(cfg.own_smtp.tls || 'starttls') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      <button class="btn btn-primary btn-sm" id="u-smtp-save">Save my mail server</button>
    </details>

    <details class="card channel-card own-server" ${cfg.own_telegram.enabled ? 'open' : ''}>
      <summary><h3>Use my own Telegram bot</h3></summary>
      <p class="channel-sub">Deliver to a bot you control. Your own bot only sends notifications —
        commands like /add still go to the shared bot.</p>
      <label class="channel-lbl" style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        ${switchHTML('u-tg-enabled', cfg.own_telegram.enabled, 'Use my bot')}
        Use my bot
      </label>
      <div class="field">
        <label for="u-tg-token">Bot token ${cfg.own_telegram.token_set ? '<span class="cred-ok">stored</span>' : '<span class="cred-none">not set</span>'}</label>
        <input id="u-tg-token" type="password" autocomplete="new-password"
               placeholder="${cfg.own_telegram.token_set ? 'Leave blank to keep it' : '123456:ABC-DEF...'}">
      </div>
      <p class="channel-sub">${cfg.own_telegram.chat_set
        ? 'Chat found: <strong>' + cfg.own_telegram.chat_id + '</strong>'
        : 'After saving the token, send <strong>/start</strong> to your bot, then press Find my chat.'}</p>
      <div class="channel-actions">
        <button class="btn btn-primary btn-sm" id="u-tg-save">Save my bot</button>
        <button class="btn btn-sm" id="u-tg-discover" ${cfg.own_telegram.token_set ? '' : 'disabled'}>Find my chat</button>
      </div>
    </details>

    <div class="settings-actions">
      <button class="btn btn-primary" id="notify-save">Save changes</button>
      <button class="btn" id="notify-test">Send test notification</button>
      <a href="#/settings/wording" class="btn btn-ghost btn-sm">Message wording →</a>
    </div>
    <div id="notify-result"></div>
  `;

  document.getElementById('app').innerHTML = shellHTML('/settings/notifications', main, 'Settings · Notifications');
  bindShell('/settings/notifications');
  bindNotificationSettings(cfg);
  bindOwnServerForms();
}

function bindNotificationSettings(cfg) {
  const out = document.getElementById('notify-result');

  document.getElementById('notify-save')?.addEventListener('click', async () => {
    const body = {
      email_enabled: !!document.getElementById('email-enabled')?.checked,
      telegram_enabled: !!document.getElementById('tg-enabled')?.checked,
      advance_minutes: Number(document.getElementById('advance-minutes').value),
    };
    const addr = document.getElementById('email-address');
    if (addr) body.email_address = addr.value.trim();
    try {
      await API.patch('/api/me/notify', body);
      showToast('Settings saved');
      await renderNotificationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('notify-test')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await API.post('/api/me/notify/test');
      // Report per channel: one can succeed while the other fails.
      out.innerHTML = Object.entries(res.results).map(([channel, r]) =>
        `<p class="test-result ${r.ok ? 'ok' : 'bad'}">${escapeHTML(channel)}: ${r.ok ? 'delivered' : escapeHTML(r.error)}</p>`
      ).join('');
      showToast('Test finished');
    } catch (err) {
      out.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send test notification';
    }
  });

  document.getElementById('tg-link')?.addEventListener('click', async () => {
    try {
      const res = await API.post('/api/me/telegram/link-code');
      const mins = Math.max(1, Math.round((new Date(res.expires_at) - new Date()) / 60000));
      document.getElementById('tg-link-out').innerHTML = `
        <div class="link-code">
          <p>Send this to the bot on Telegram:</p>
          <code>${escapeHTML(res.command)}</code>
          <p class="channel-sub">Expires in ${mins} minute${mins === 1 ? '' : 's'}. Come back and reload once it is linked.</p>
          <button class="btn btn-sm" id="tg-recheck">I've sent it — check now</button>
        </div>`;
      document.getElementById('tg-recheck').addEventListener('click', renderNotificationSettings);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('tg-unlink')?.addEventListener('click', async () => {
    try {
      await API.post('/api/me/telegram/unlink');
      showToast('Telegram unlinked');
      await renderNotificationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ------------------------------------------------- admin: delivery settings

const TLS_MODES = [
  ['starttls', 'STARTTLS (usually port 587)'],
  ['implicit', 'Implicit TLS / SMTPS (usually port 465)'],
  ['none', 'No encryption (local catcher only)'],
];

// secretField renders an input for a credential that is never sent back to the
// browser: blank means "leave the stored one alone".
function secretField(id, label, state) {
  const status = state.unreadable
    ? `<span class="cred-warn">stored, but no longer readable — SESSION_KEY changed, re-enter it</span>`
    : state.set
      ? `<span class="cred-ok">stored${state.hint ? ' (' + escapeHTML(state.hint) + ')' : ''}</span>`
      : `<span class="cred-none">not set</span>`;
  return `
    <div class="field">
      <label for="${id}">${escapeHTML(label)} ${status}</label>
      <input id="${id}" type="password" autocomplete="new-password"
             placeholder="${state.set ? 'Leave blank to keep the stored value' : ''}">
    </div>`;
}

async function renderAdminDelivery() {
  let cfg;
  try {
    cfg = await API.get('/api/admin/settings');
  } catch (err) {
    adminShell(emptyState('Could not load settings', escapeHTML(err.message), '', 'warn'), 'Delivery configuration');
    return;
  }
  adminState.settings = cfg;
  const smtp = cfg.smtp;
  const tg = cfg.telegram;

  const body = `
    <div class="card channel-card">
      <div class="channel-head">
        <div class="channel-title">
          <span class="channel-ico ico-mail">${actionIconSVG('mail')}</span>
          <div>
            <h3>Email (SMTP)</h3>
            <p>Used for everyone who has not configured their own mail server.</p>
          </div>
        </div>
        ${switchHTML('a-smtp-enabled', smtp.enabled, 'SMTP enabled')}
      </div>
      <div class="form-grid">
        <div class="field"><label for="a-smtp-host">Host</label>
          <input id="a-smtp-host" value="${escapeHTML(smtp.host || '')}" placeholder="smtp.example.com"></div>
        <div class="field"><label for="a-smtp-port">Port</label>
          <input id="a-smtp-port" type="number" value="${smtp.port || 587}"></div>
        <div class="field"><label for="a-smtp-user">Username</label>
          <input id="a-smtp-user" value="${escapeHTML(smtp.username || '')}" autocomplete="off"></div>
        ${secretField('a-smtp-pass', 'Password', { set: smtp.password_set, unreadable: smtp.unreadable })}
        <div class="field"><label for="a-smtp-from">From address</label>
          <input id="a-smtp-from" type="email" value="${escapeHTML(smtp.from || '')}" placeholder="reminders@example.com"></div>
        <div class="field"><label for="a-smtp-tls">Encryption</label>
          <select id="a-smtp-tls">${TLS_MODES.map(([v, l]) =>
            `<option value="${v}"${(smtp.tls || 'starttls') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
    </div>

    <div class="card channel-card">
      <div class="channel-head">
        <div class="channel-title">
          <span class="channel-ico ico-tg">${actionIconSVG('send')}</span>
          <div>
            <h3>Telegram bot</h3>
            <p>The shared bot. It serves commands and delivers to anyone who has linked a chat.</p>
          </div>
        </div>
        ${switchHTML('a-tg-enabled', tg.enabled, 'Telegram enabled')}
      </div>
      ${secretField('a-tg-token', 'Bot token', { set: tg.token_set, hint: tg.token_hint, unreadable: tg.unreadable })}
      <p class="channel-sub">Create one with <strong>@BotFather</strong>. Changing the token takes effect within a few seconds — no restart needed.</p>
    </div>

    <div class="settings-actions">
      <button class="btn btn-primary" id="a-save">Save changes</button>
      <button class="btn" id="a-test">Send test to myself</button>
      <span class="admin-count">${cfg.updated_at ? 'Last changed ' + new Date(cfg.updated_at).toLocaleString() : 'Never configured'}</span>
    </div>
    <div id="a-result"></div>
    <section class="card channel-card delivery-log" aria-labelledby="delivery-log-title">
      <div class="delivery-log-head"><div><h3 id="delivery-log-title">Delivery attempts</h3>
        <p class="channel-sub">Search and review delivery activity from the last 30 days.</p></div>
        <button type="button" class="btn btn-sm" id="a-log-refresh">Refresh</button>
      </div>
      <div class="delivery-log-filters">
        <div class="field log-search"><label for="a-log-search">Search</label>
          <input id="a-log-search" type="search" placeholder="Search details or channel" value="${escapeHTML(adminLogState.q)}"></div>
        ${[
          ['status', 'Status', [['', 'All statuses'], ['sent', 'Sent'], ['failed', 'Failed']]],
          ['channel', 'Channel', [['', 'All channels'], ['email', 'Email'], ['telegram', 'Telegram']]],
          ['kind', 'Kind', [['', 'All kinds'], ['due', 'Due'], ['advance', 'Advance'], ['test', 'Test']]],
          ['sort', 'Sort by', [['created_at', 'Date'], ['channel', 'Channel'], ['kind', 'Kind'], ['status', 'Status']]],
          ['order', 'Order', [['desc', 'Descending'], ['asc', 'Ascending']]],
          ['limit', 'Per page', [['25', '25'], ['50', '50'], ['100', '100'], ['10', '10']]],
        ].map(([key, label, options]) => `<div class="field"><label for="a-log-${key}">${label}</label>
          <select id="a-log-${key}" data-log-filter="${key}">${options.map(([value, text]) =>
            `<option value="${value}" ${String(adminLogState[key]) === value ? 'selected' : ''}>${text}</option>`).join('')}</select></div>`).join('')}
        <div class="field"><label for="a-log-from">From</label><input type="date" id="a-log-from" data-log-filter="from" value="${escapeHTML(adminLogState.from)}"></div>
        <div class="field"><label for="a-log-to">Through</label><input type="date" id="a-log-to" data-log-filter="to" value="${escapeHTML(adminLogState.to)}"></div>
        <button type="button" class="btn btn-sm" id="a-log-clear">Clear filters</button>
      </div>
      <div id="a-log" aria-live="polite"><p class="channel-sub">Loading…</p></div>
      <div class="delivery-log-pagination" id="a-log-pagination"></div>
    </section>
  `;

  adminShell(body, 'Delivery configuration');
  bindAdminDelivery();
  bindAdminDeliveryLog();
  loadAdminDeliveryLog();
}

function bindAdminDelivery() {
  const out = document.getElementById('a-result');

  document.getElementById('a-save')?.addEventListener('click', async () => {
    const pass = document.getElementById('a-smtp-pass').value;
    const token = document.getElementById('a-tg-token').value;
    const body = {
      smtp: {
        enabled: document.getElementById('a-smtp-enabled').checked,
        host: document.getElementById('a-smtp-host').value.trim(),
        port: Number(document.getElementById('a-smtp-port').value) || 587,
        username: document.getElementById('a-smtp-user').value.trim(),
        from: document.getElementById('a-smtp-from').value.trim(),
        tls: document.getElementById('a-smtp-tls').value,
      },
      telegram: { enabled: document.getElementById('a-tg-enabled').checked },
    };
    // Only send a credential when one was typed: blank means "keep it".
    if (pass !== '') body.smtp.password = pass;
    if (token !== '') body.telegram.bot_token = token;

    try {
      await API.patch('/api/admin/settings', body);
      showToast('Delivery settings saved');
      await renderAdminDelivery();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('a-test')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await API.post('/api/admin/settings/test');
      out.innerHTML = Object.entries(res.results).map(([channel, r]) =>
        `<p class="test-result ${r.ok ? 'ok' : 'bad'}">${escapeHTML(channel)}${r.to ? ' → ' + escapeHTML(r.to) : ''}: ${r.ok ? 'delivered' : escapeHTML(r.error)}</p>`
      ).join('');
    } catch (err) {
      out.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send test to myself';
      loadAdminDeliveryLog();
    }
  });
}

function bindAdminDeliveryLog() {
  const search = document.getElementById('a-log-search');
  search?.addEventListener('input', () => {
    adminLogState.q = search.value.trim();
    adminLogState.page = 1;
    adminLogRequest++;
    clearTimeout(adminLogSearchTimer);
    adminLogSearchTimer = setTimeout(loadAdminDeliveryLog, 300);
  });
  document.querySelectorAll('[data-log-filter]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.logFilter;
      adminLogState[key] = key === 'limit' ? Number(input.value) : input.value;
      adminLogState.page = 1;
      clearTimeout(adminLogSearchTimer);
      loadAdminDeliveryLog();
    });
  });
  document.getElementById('a-log-clear')?.addEventListener('click', () => {
    Object.assign(adminLogState, { q: '', status: '', channel: '', kind: '', from: '', to: '', page: 1 });
    search.value = '';
    document.querySelectorAll('[data-log-filter]').forEach((input) => { input.value = String(adminLogState[input.dataset.logFilter]); });
    clearTimeout(adminLogSearchTimer);
    loadAdminDeliveryLog();
  });
  document.getElementById('a-log-refresh')?.addEventListener('click', () => {
    clearTimeout(adminLogSearchTimer);
    loadAdminDeliveryLog();
  });
  document.getElementById('a-log-pagination')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-log-page]');
    if (!button || button.disabled) return;
    adminLogState.page = Number(button.dataset.logPage);
    loadAdminDeliveryLog();
  });
}

function deliveryLogDateBound(value, endOfDay = false) {
  if (!value) return '';
  const date = parseYMD(value);
  if (endOfDay) date.setDate(date.getDate() + 1);
  const zone = safeTimeZone(state.user?.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return vacationUntilISO(localDateParts(date).date, '00:00', zone);
}

async function loadAdminDeliveryLog() {
  const box = document.getElementById('a-log');
  const pagination = document.getElementById('a-log-pagination');
  if (!box || !pagination) return;
  const request = ++adminLogRequest;
  const params = new URLSearchParams();
  for (const key of ['q', 'status', 'channel', 'kind', 'sort', 'order', 'limit', 'page']) {
    if (adminLogState[key] !== '') params.set(key, String(adminLogState[key]));
  }
  const from = deliveryLogDateBound(adminLogState.from);
  const to = deliveryLogDateBound(adminLogState.to, true);
  if (from && to && from >= to) {
    box.innerHTML = '<p class="test-result bad">The end date must be on or after the start date.</p>';
    pagination.innerHTML = '';
    return;
  }
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  box.setAttribute('aria-busy', 'true');
  try {
    const res = await API.get('/api/admin/deliveries?' + params);
    if (request !== adminLogRequest || !box.isConnected) return;
    const rows = res.deliveries || [];
    adminLogState.page = res.page || 1;
    const pages = Math.max(1, Math.ceil(res.total / res.limit));
    if (!rows.length) {
      box.innerHTML = '<div class="delivery-log-empty">No delivery attempts match these filters.</div>';
    } else {
      box.innerHTML = `
      <div class="admin-table-wrap delivery-log-table-wrap">
        <table class="admin-table delivery-log-table">
          <thead><tr><th>When</th><th>Channel</th><th>Kind</th><th>Status</th><th>Detail</th></tr></thead>
          <tbody>${rows.map((d) => `
            <tr>
              <td class="admin-when" data-label="When">${escapeHTML(new Date(d.created_at).toLocaleString(undefined,
                { timeZone: safeTimeZone(state.user?.timezone) || undefined }))}</td>
              <td data-label="Channel">${escapeHTML(d.channel)}</td>
              <td data-label="Kind">${escapeHTML(d.kind)}</td>
              <td data-label="Status"><span class="badge ${d.status === 'sent' ? 'badge-ok' : 'badge-failed'}">${escapeHTML(d.status)}</span></td>
              <td class="admin-detail" data-label="Detail">${escapeHTML(d.detail || '—')}</td>
            </tr>`).join('')}</tbody>
        </table>
      </div>`;
    }
    const start = res.total ? (adminLogState.page - 1) * res.limit + 1 : 0;
    const end = Math.min(adminLogState.page * res.limit, res.total);
    pagination.innerHTML = `
      <span>Showing ${start}–${end} of ${res.total}</span>
      <div><button type="button" class="btn btn-sm" data-log-page="${adminLogState.page - 1}" ${adminLogState.page <= 1 ? 'disabled' : ''}>Previous</button>
        <span>Page ${adminLogState.page} of ${pages}</span>
        <button type="button" class="btn btn-sm" data-log-page="${adminLogState.page + 1}" ${adminLogState.page >= pages ? 'disabled' : ''}>Next</button></div>`;
  } catch (err) {
    if (request !== adminLogRequest || !box.isConnected) return;
    box.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
    pagination.innerHTML = '';
  } finally {
    if (request === adminLogRequest) box.removeAttribute('aria-busy');
  }
}

// ------------------------------------------------------- template editing

const TEMPLATE_FIELDS = [
  ['email_subject', 'Email subject', 'input'],
  ['email_html', 'Email body (HTML)', 'code'],
  ['email_css', 'Email CSS', 'code'],
  ['email_text', 'Email body (plain text)', 'code'],
  ['telegram_text', 'Telegram message', 'code'],
];

function templateFieldHTML(key, label, kind, values) {
  const rows = key === 'email_html' || key === 'email_css' ? 14 : 7;
  return `
    <div class="field">
      <label for="t-${key}">${escapeHTML(label)}</label>
      ${kind === 'input'
        ? `<input id="t-${key}" value="${escapeHTML(values[key] || '')}">`
        : `<textarea id="t-${key}" rows="${rows}" spellcheck="false">${escapeHTML(values[key] || '')}</textarea>`}
    </div>`;
}

function templateEditorHTML(values, opts = {}) {
  const hint = opts.inheritHint || 'Leave a field blank to use the default.';
  const name = opts.nameField ? `
    <div class="field">
      <label for="t-name">Name</label>
      <input id="t-name" value="${escapeHTML(values.name || '')}" maxlength="80">
    </div>` : '';
  const rest = TEMPLATE_FIELDS
    .filter(([key]) => key !== 'email_subject' && key !== 'email_html' && key !== 'email_css')
    .map(([key, label, kind]) => templateFieldHTML(key, label, kind, values)).join('');
  return `
    <p class="channel-sub">${escapeHTML(hint)}</p>
    <details class="var-ref">
      <summary>Available variables</summary>
      <ul>${(opts.variables || []).map((v) =>
        `<li><code>{{${escapeHTML(v.Name)}}}</code> — ${escapeHTML(v.Description)}</li>`).join('')}</ul>
    </details>
    ${name}
    ${templateFieldHTML('email_subject', 'Email subject', 'input', values)}
    <div class="mail-design">
      ${templateFieldHTML('email_html', 'Email body (HTML)', 'code', values)}
      ${templateFieldHTML('email_css', 'Email CSS', 'code', values)}
    </div>
    ${rest}
    <div class="field">
      <label for="t-telegram_parse_mode">Telegram formatting</label>
      <select id="t-telegram_parse_mode">
        <option value="markdownv2"${(values.telegram_parse_mode || 'markdownv2') === 'markdownv2' ? ' selected' : ''}>MarkdownV2 (bold, italics)</option>
        <option value="plain"${values.telegram_parse_mode === 'plain' ? ' selected' : ''}>Plain text (safest)</option>
      </select>
    </div>`;
}

function readTemplateEditor() {
  const out = {};
  for (const [key] of TEMPLATE_FIELDS) out[key] = document.getElementById('t-' + key).value;
  out.telegram_parse_mode = document.getElementById('t-telegram_parse_mode').value;
  const name = document.getElementById('t-name');
  if (name) out.name = name.value;
  return out;
}

let mailEditor = null;

function mailAPI(scope) {
  return scope === 'admin' ? '/api/admin/mail-templates' : '/api/me/mail-templates';
}

function mailPreviewAPI(scope) {
  return scope === 'admin' ? '/api/admin/templates/preview' : '/api/me/templates/preview';
}

// MAIL_AI_PROMPT, parseMailAIResult, copyMailAIPrompt and the inbox-style
// preview live in wording-ai.js so the wording page and this panel share them.

let mailPasteOpen = false;

function mailPayloadFromTemplate(t) {
  return {
    email_subject: t.email_subject || '',
    email_html: t.email_html || '',
    email_css: t.email_css || '',
    email_text: t.email_text || '',
    telegram_text: t.telegram_text || '',
    telegram_parse_mode: t.telegram_parse_mode || 'markdownv2',
  };
}

function mailTemplateCards(templates, editorOpen) {
  if (!templates.length) {
    if (editorOpen) return '';
    return emptyState('No mail templates yet', 'Add one to design the email with HTML and CSS, and to write the message.', '', 'mail');
  }
  return `<div class="template-grid">${templates.map((t) => `
    <article class="card template-card">
      <h3>${escapeHTML(t.name)}${t.active ? ' <span class="badge badge-ok">In use</span>' : ''}</h3>
      <p class="page-sub">${escapeHTML(t.email_subject || 'Default subject')}</p>
      <div class="settings-actions">
        <button class="btn btn-sm btn-primary" data-use-mail="${t.id}"${t.active ? ' disabled' : ''}>Use</button>
        <button class="btn btn-sm" data-view-mail="${t.id}">View as mail</button>
        <button class="btn btn-sm" data-edit-mail="${t.id}">Edit</button>
        <button class="btn btn-sm btn-danger" data-delete-mail="${t.id}">Delete</button>
      </div>
    </article>`).join('')}</div>`;
}

async function renderAdminTemplates() {
  let cfg;
  try {
    cfg = await API.get('/api/admin/settings');
  } catch (err) {
    adminShell(emptyState('Could not load templates', escapeHTML(err.message), '', 'warn'), 'Notification templates');
    return;
  }
  adminState.settings = cfg;
  let lib;
  try {
    lib = await API.get('/api/admin/mail-templates');
  } catch (err) {
    adminShell(emptyState('Could not load templates', escapeHTML(err.message), '', 'warn'), 'Notification templates');
    return;
  }
  adminShell(mailLibraryHTML(lib, cfg.variables, 'admin'), 'Notification templates');
  bindMailLibrary('admin', renderAdminTemplates);
}

// bindTemplateEditor is shared by the admin and per-user editors: the only
// difference between them is which endpoints they call.
function bindTemplateEditor(actions) {
  document.getElementById('t-save')?.addEventListener('click', async () => {
    try {
      await actions.save(readTemplateEditor());
      showToast('Templates saved');
      await actions.after();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('t-preview')?.addEventListener('click', async () => {
    const out = document.getElementById('t-preview-out');
    try {
      const res = await actions.preview(readTemplateEditor());
      out.innerHTML = ['due', 'advance'].map((kind) => {
        const p = res[kind];
        return `
          <div class="card channel-card preview-card">
            <h3>Preview — ${kind === 'due' ? 'at the due time' : 'advance notice'}</h3>
            ${(p.warnings || []).map((wmsg) =>
              `<p class="test-result bad">${escapeHTML(wmsg)}</p>`).join('')}
            <p class="preview-label">Subject</p>
            <p class="preview-subject">${escapeHTML(p.subject)}</p>
            <p class="preview-label">HTML</p>
            <iframe class="preview-frame" sandbox srcdoc="${escapeHTML(p.html)}" title="Email preview"></iframe>
            <p class="preview-label">Plain text</p>
            <pre class="preview-pre">${escapeHTML(p.text)}</pre>
            <p class="preview-label">Telegram</p>
            <pre class="preview-pre">${escapeHTML(p.telegram)}</pre>
          </div>`;
      }).join('');
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      out.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
    }
  });

  document.getElementById('t-reset')?.addEventListener('click', async () => {
    if (!confirm('Clear these templates and go back to the defaults?')) return;
    try {
      await actions.reset();
      showToast('Templates reset');
      await actions.after();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ------------------------------------------------- user: own servers + wording

function bindOwnServerForms() {
  document.getElementById('u-smtp-save')?.addEventListener('click', async () => {
    const pass = document.getElementById('u-smtp-pass').value;
    const body = {
      enabled: document.getElementById('u-smtp-enabled').checked,
      host: document.getElementById('u-smtp-host').value.trim(),
      port: Number(document.getElementById('u-smtp-port').value) || 587,
      username: document.getElementById('u-smtp-user').value.trim(),
      from: document.getElementById('u-smtp-from').value.trim(),
      tls: document.getElementById('u-smtp-tls').value,
    };
    if (pass !== '') body.password = pass;
    try {
      await API.patch('/api/me/notify/smtp', body);
      showToast('Your mail server was saved');
      await renderNotificationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('u-tg-save')?.addEventListener('click', async () => {
    const token = document.getElementById('u-tg-token').value.trim();
    const body = { enabled: document.getElementById('u-tg-enabled').checked };
    if (token !== '') body.bot_token = token;
    try {
      await API.patch('/api/me/notify/telegram', body);
      showToast('Your bot was saved');
      await renderNotificationSettings();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('u-tg-discover')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Looking…';
    try {
      await API.post('/api/me/notify/telegram/discover');
      showToast('Chat found');
      await renderNotificationSettings();
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Find my chat';
    }
  });
}

function mailLibraryHTML(lib, variables, scope) {
  const templates = lib.templates || [];
  const editing = mailEditor && mailEditor.scope === scope;
  const hint = scope === 'admin'
    ? 'These designs are for the whole instance. Use one to make it the wording everyone inherits. Leave a field blank to keep the built-in default.'
    : 'Leave a field blank to keep what the instance already provides. Use a template to send your reminders with it.';
  const form = editing ? `
    <div class="card channel-card">
      <h3>${mailEditor.mode === 'add' ? 'New mail template' : 'Edit mail template'}</h3>
      ${templateEditorHTML(mailEditor.values, { variables, nameField: true, inheritHint: hint })}
      <div class="settings-actions">
        <button class="btn btn-primary" id="t-save">${mailEditor.mode === 'add' ? 'Add template' : 'Save template'}</button>
        <button class="btn" id="t-view-mail">View as mail</button>
        <button class="btn" id="t-preview">Preview</button>
        <button class="btn" id="t-cancel">Cancel</button>
      </div>
    </div>
    <div id="t-preview-out"></div>` : '';
  const pasteBox = mailPasteOpen ? `
    <div class="card channel-card" id="mail-paste-box">
      <h3>Paste AI result</h3>
      <p class="channel-sub">Paste the JSON from your AI assistant, then fill the form.</p>
      <div class="field"><textarea id="mail-paste-json" rows="10" spellcheck="false" placeholder='{"name":"…","email_subject":"…",…}'></textarea></div>
      <div class="settings-actions">
        <button class="btn btn-primary" id="mail-paste-apply">Fill form</button>
        <button class="btn" id="mail-paste-cancel">Cancel</button>
      </div>
    </div>` : '';
  return `
    <div class="settings-actions" style="margin-bottom:16px;flex-wrap:wrap">
      <button class="btn btn-primary" id="mail-add">Add template</button>
      <button class="btn" id="mail-copy-prompt" type="button">Copy AI prompt</button>
      <button class="btn" id="mail-paste-open" type="button">Paste AI result</button>
    </div>
    ${pasteBox}
    ${mailTemplateCards(templates, !!editing || mailPasteOpen)}
    ${form}
    <div id="mail-view-out"></div>
  `;
}

function bindMailLibrary(scope, after) {
  const base = mailAPI(scope);
  const previewAPI = mailPreviewAPI(scope);

  async function showViewAsMail(payload) {
    const out = document.getElementById('mail-view-out') || document.getElementById('t-preview-out');
    if (!out) return;
    out.innerHTML = '<p class="page-sub">Loading preview…</p>';
    try {
      const res = await API.post(previewAPI, payload);
      out.innerHTML = mailPreviewAsInboxHTML(res);
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      out.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
    }
  }

  document.getElementById('mail-copy-prompt')?.addEventListener('click', () => copyMailAIPrompt());
  document.getElementById('mail-paste-open')?.addEventListener('click', () => {
    mailPasteOpen = true;
    if (!mailEditor) mailEditor = { scope, mode: 'add', values: { telegram_parse_mode: 'markdownv2' } };
    after();
  });
  document.getElementById('mail-paste-cancel')?.addEventListener('click', () => {
    mailPasteOpen = false;
    after();
  });
  document.getElementById('mail-paste-apply')?.addEventListener('click', () => {
    const raw = document.getElementById('mail-paste-json')?.value || '';
    try {
      const vals = parseMailAIResult(raw);
      mailEditor = { scope, mode: 'add', values: vals };
      mailPasteOpen = false;
      showToast('Form filled — review and save');
      after();
    } catch {
      showToast('Invalid JSON — check the AI response', 'error');
    }
  });

  document.getElementById('mail-add')?.addEventListener('click', () => {
    mailEditor = { scope, mode: 'add', values: { telegram_parse_mode: 'markdownv2' } };
    mailPasteOpen = false;
    after();
  });
  document.querySelectorAll('[data-edit-mail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const lib = await API.get(base);
        const found = (lib.templates || []).find((t) => t.id === btn.dataset.editMail);
        if (!found) {
          showToast('That template is gone', 'error');
          return;
        }
        mailEditor = { scope, mode: 'edit', id: found.id, values: found };
        after();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
  document.querySelectorAll('[data-use-mail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await API.post(`${base}/${btn.dataset.useMail}/use`);
        showToast('Template in use');
        mailEditor = null;
        after();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
  document.querySelectorAll('[data-view-mail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const lib = await API.get(base);
        const found = (lib.templates || []).find((t) => t.id === btn.dataset.viewMail);
        if (!found) {
          showToast('That template is gone', 'error');
          return;
        }
        await showViewAsMail(mailPayloadFromTemplate(found));
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
  document.querySelectorAll('[data-delete-mail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this mail template?')) return;
      try {
        await API.delete(`${base}/${btn.dataset.deleteMail}`);
        showToast('Template deleted');
        if (mailEditor && mailEditor.id === btn.dataset.deleteMail) mailEditor = null;
        after();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
  document.getElementById('t-cancel')?.addEventListener('click', () => {
    mailEditor = null;
    after();
  });
  document.getElementById('t-save')?.addEventListener('click', async () => {
    const vals = readTemplateEditor();
    try {
      if (mailEditor.mode === 'add') {
        await API.post(base, vals);
        showToast('Template added');
      } else {
        await API.request(`${base}/${mailEditor.id}`, { method: 'PUT', body: JSON.stringify(vals) });
        showToast('Template saved');
      }
      mailEditor = null;
      after();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('t-view-mail')?.addEventListener('click', () => {
    showViewAsMail(readTemplateEditor());
  });
  document.getElementById('t-preview')?.addEventListener('click', async () => {
    const out = document.getElementById('t-preview-out');
    try {
      const res = await API.post(previewAPI, readTemplateEditor());
      out.innerHTML = ['due', 'advance'].map((kind) => {
        const p = res[kind];
        return `
          <div class="card channel-card preview-card">
            <h3>Preview — ${kind === 'due' ? 'at the due time' : 'advance notice'}</h3>
            ${(p.warnings || []).map((wmsg) =>
              `<p class="test-result bad">${escapeHTML(wmsg)}</p>`).join('')}
            <p class="preview-label">Subject</p>
            <p class="preview-subject">${escapeHTML(p.subject)}</p>
            <p class="preview-label">HTML</p>
            <iframe class="preview-frame" sandbox srcdoc="${escapeHTML(p.html)}" title="Email preview"></iframe>
            <p class="preview-label">Plain text</p>
            <pre class="preview-pre">${escapeHTML(p.text)}</pre>
            <p class="preview-label">Telegram</p>
            <pre class="preview-pre">${escapeHTML(p.telegram)}</pre>
          </div>`;
      }).join('');
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      out.innerHTML = `<p class="test-result bad">${escapeHTML(err.message)}</p>`;
    }
  });
}
