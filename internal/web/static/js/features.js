/* Feature routes: calendar, lists, settings sub-pages. */
window.DR_FEATURE_ROUTES = {
  '/calendar': renderCalendar,
  '/lists': renderLists,
  '/settings/wording': renderMessageWording,
};

const featureState = {
  calendarMonth: new Date(),
  selectedDay: null,
};

const LIST_PALETTE = ['#7cacf8', '#f5a623', '#6bcf7f', '#f07178', '#b48ef0', '#4ec3d4'];

function localDayKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calendarEventDayKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTimeZone(state.user?.timezone) || undefined,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const part = (name) => parts.find((p) => p.type === name)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// The calendar API is optional; reminders are a complete fallback.
async function loadCalendarEvents(from, to) {
  try {
    const data = await API.get(`/api/calendar?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`);
    return data.events || [];
  } catch {
    await loadReminders();
    return (state.reminders || [])
      .filter((r) => r.status !== 'cancelled')
      .map((r) => ({
        id: r.id,
        title: r.title,
        start: r.due_at,
        status: r.status,
        priority: r.priority,
        timezone: r.timezone,
        pinned: r.pinned,
        recurrence: r.recurrence,
        hidden: r.hidden,
      }));
  }
}

// ---------------------------------------------------------------- calendar

function calDotClass(ev) {
  if (ev.status === 'done') return 'cal-dot-done';
  if (ev.status === 'cancelled' || ev.status === 'paused') return '';
  if (new Date(ev.start) < new Date()) return 'cal-dot-overdue';
  if (ev.priority === 'urgent' || ev.priority === 'high') return `cal-dot-${ev.priority}`;
  return '';
}

async function renderCalendar() {
  const todayKey = calendarEventDayKey(new Date());
  if (!featureState.selectedDay) {
    featureState.selectedDay = todayKey;
    featureState.calendarMonth = new Date(todayKey + 'T12:00:00');
  }
  const year = featureState.calendarMonth.getFullYear();
  const month = featureState.calendarMonth.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  const from = new Date(year, month, 1 - firstDow - 1);
  const to = new Date(year, month, 1 - firstDow + totalCells + 1, 23, 59, 59);
  const events = await loadCalendarEvents(from, to);
  const byDay = {};
  events.forEach((ev) => {
    const key = calendarEventDayKey(ev.start);
    if (!key) return;
    if (!byDay[key]) byDay[key] = [];
    byDay[key].push(ev);
  });

  const monthLabel = featureState.calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  let cells = '';
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(year, month, 1 - firstDow + i);
    const key = localDayKey(d.toISOString());
    const inMonth = d.getMonth() === month;
    const shown = (byDay[key] || []).filter((ev) => ev.status !== 'cancelled')
      .sort((a, b) => new Date(a.start) - new Date(b.start));
    const dots = shown.slice(0, 3)
      .map((ev) => `<i class="cal-dot ${calDotClass(ev)}" aria-hidden="true"></i>`)
      .join('');
    const isToday = key === todayKey;
    const isSelected = featureState.selectedDay === key;
    const ariaLabel = `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}${shown.length ? `, ${shown.length} reminder${shown.length !== 1 ? 's' : ''}` : ''}`;
    cells += `<button type="button" class="cal-cell${inMonth ? '' : ' cal-out'}${isToday ? ' cal-today' : ''}${isSelected ? ' cal-selected' : ''}" data-day="${key}" aria-label="${escapeHTML(ariaLabel)}" aria-pressed="${isSelected}"${isToday ? ' aria-current="date"' : ''}>
      <span class="cal-day-num">${d.getDate()}</span>
      <span class="cal-dots">${dots}</span>
    </button>`;
  }

  const selectedEvents = (byDay[featureState.selectedDay] || [])
    .filter((ev) => ev.status !== 'cancelled')
    .sort((a, b) => new Date(a.start) - new Date(b.start));
  const selectedLabel = new Date(featureState.selectedDay + 'T12:00:00')
    .toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const agenda = `
    <section class="cal-agenda" aria-label="Selected day agenda">
      <div class="cal-agenda-head">
        <div><span class="cal-agenda-eyebrow">Day agenda</span><h2>${escapeHTML(selectedLabel)}</h2></div>
        <button class="cal-add" type="button" id="cal-add-day">${actionIconSVG('plus')}<span>Add reminder</span></button>
      </div>
      ${selectedEvents.length ? `<div class="cal-agenda-list">${selectedEvents.map((ev) => `
        <div class="cal-srow">
          <i class="cal-dot ${calDotClass(ev)} cal-srow-dot" aria-hidden="true"></i>
          <span class="cal-srow-when">${escapeHTML(new Date(ev.start).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: safeTimeZone(state.user?.timezone) || undefined }))}</span>
          <span class="cal-srow-title">${ev.hidden ? iconHTML('lock') : ''}${escapeHTML(ev.hidden ? 'Hidden reminder' : ev.title)}</span>
          ${ev.status === 'done' || ev.status === 'paused' ? `<span class="cal-status">${escapeHTML(ev.status)}</span>` : ''}
          <button type="button" class="icon-btn" data-action="detail" data-id="${escapeHTML(ev.id)}" aria-label="Details for ${escapeHTML(ev.hidden ? 'hidden reminder' : ev.title)}">${actionIconSVG('chevron-right')}</button>
        </div>`).join('')}</div>` : '<p class="cal-agenda-empty">No reminders scheduled for this day.</p>'}
    </section>`;

  const main = `
    <div class="cal-page-head"><h1 class="page-title">Calendar</h1><p class="page-sub">Browse reminders by date.</p></div>
    <div class="cal-layout">
    <div class="cal-grid-wrap">
    <div class="cal-headrow">
      <div class="cal-month">
        <button class="icon-btn" id="cal-prev" type="button" aria-label="Previous month">${actionIconSVG('chevron-left')}</button>
        <strong>${monthLabel}</strong>
        <button class="icon-btn" id="cal-next" type="button" aria-label="Next month">${actionIconSVG('chevron-right')}</button>
      </div>
      <button class="cal-today-btn" id="cal-today" type="button">Today</button>
    </div>
        <div class="cal-weekdays">
          <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
        </div>
        <div class="cal-grid">${cells}</div>
    </div>
    ${agenda}
    </div>
  `;
  document.getElementById('app').innerHTML = shellHTML('/calendar', main, 'Calendar');
  bindShell('/calendar');
  document.getElementById('cal-prev')?.addEventListener('click', () => {
    featureState.calendarMonth = new Date(year, month - 1, 1);
    featureState.selectedDay = localDayKey(featureState.calendarMonth);
    renderCalendar();
  });
  document.getElementById('cal-next')?.addEventListener('click', () => {
    featureState.calendarMonth = new Date(year, month + 1, 1);
    featureState.selectedDay = localDayKey(featureState.calendarMonth);
    renderCalendar();
  });
  document.getElementById('cal-today')?.addEventListener('click', () => {
    featureState.calendarMonth = new Date(todayKey + 'T12:00:00');
    featureState.selectedDay = todayKey;
    renderCalendar();
  });
  document.querySelectorAll('.cal-cell[data-day]').forEach((btn) => {
    btn.addEventListener('click', () => {
      featureState.selectedDay = btn.dataset.day;
      featureState.calendarMonth = new Date(btn.dataset.day + 'T12:00:00');
      renderCalendar();
    });
  });
  document.getElementById('cal-add-day')?.addEventListener('click', () => {
    const day = featureState.selectedDay;
    closeAllMenus();
    if (day) openCreatePage(new Date(day + "T00:00:00"));
  });
  bindReminderActions(document.getElementById('app'), () => renderCalendar());
}

// ---------------------------------------------------------------- lists

// The lists API is optional; without it, lists are derived from reminders.
async function loadListsOrFallback() {
  try {
    const data = await API.get('/api/lists');
    return { lists: data.lists || [], canManage: true };
  } catch {
    await loadReminders();
    const groups = {};
    (state.reminders || []).forEach((r) => {
      const id = r.list_id || 'unlisted';
      if (!groups[id]) {
        groups[id] = {
          id,
          name: id === 'unlisted' ? 'Unlisted' : 'List',
          count: 0,
          done: 0,
          overdue: 0,
          paused: false,
        };
      }
      if (r.status === 'done') groups[id].done += 1;
      else {
        groups[id].count += 1;
        if (isOverdue(r)) groups[id].overdue += 1;
      }
    });
    return { lists: Object.values(groups), canManage: false };
  }
}

async function renderLists() {
  const { lists, canManage } = await loadListsOrFallback();
  const countLabel = lists.length === 1 ? '1 list' : `${lists.length} lists`;

  const cards = lists.map((l, i) => {
    const color = l.color || LIST_PALETTE[i % LIST_PALETTE.length];
    const paused = l.paused;
    const total = l.done != null ? l.count + l.done : (l.count ?? 0);
    return `
      <article class="list-card${paused ? ' is-paused' : ''}" style="--list-color:${escapeHTML(color)}" data-list="${escapeHTML(l.id || '')}" tabindex="0">
        <h3>${escapeHTML(l.name)}
          ${paused ? '<span class="badge badge-idle">paused</span>' : `<span class="badge badge-ok">${l.count ?? 0} reminders</span>`}
        </h3>
        <p class="list-card-sub"><b>${total} total</b>${l.done ? ` · ${l.done} done` : ''}</p>
        <div class="row-actions">
          <button type="button" class="icon-btn" data-open-list aria-label="Open ${escapeHTML(l.name)}">${actionIconSVG('arrow-right')}</button>
          ${canManage ? `
            <button type="button" class="icon-btn" data-edit-list="${escapeHTML(l.id)}" aria-label="Rename ${escapeHTML(l.name)}">${actionIconSVG('pencil')}</button>
            ${paused
              ? `<button type="button" class="icon-btn" data-resume="${escapeHTML(l.id)}" aria-label="Resume ${escapeHTML(l.name)}">${actionIconSVG('play')}</button>`
              : `<button type="button" class="icon-btn" data-pause="${escapeHTML(l.id)}" aria-label="Pause ${escapeHTML(l.name)}">${actionIconSVG('pause')}</button>`}
            <button type="button" class="icon-btn danger" data-delete-list="${escapeHTML(l.id)}" aria-label="Delete ${escapeHTML(l.name)}">${actionIconSVG('trash')}</button>
          ` : ''}
        </div>
      </article>`;
  }).join('');

  const body = lists.length
    ? `<div class="list-cards">${cards}</div>
       <p class="list-page-footer"><a href="#/reminders" class="btn btn-ghost btn-sm">View all reminders →</a></p>`
    : `<div class="list-empty">${emptyState(
        'No lists yet',
        canManage ? 'Create a list to organize reminders.' : 'Add a reminder with a list to see groups here. Reminders always show under All reminders.',
        canManage ? '<button class="btn btn-primary" data-new-list>Create list</button>' : '<a href="#/reminders" class="btn btn-primary btn-sm">View all reminders</a>',
        'list')}</div>`;

  const main = `
    <div class="page-header-row">
      <div>
        <h1 class="page-title">Lists</h1>
        <p class="page-sub">${countLabel}</p>
      </div>
      ${canManage && lists.length ? '<button class="btn btn-primary btn-sm btn-with-icon" data-new-list>' + iconHTML('plus') + '<span class="btn-label">New list</span></button>' : ''}
    </div>
    ${body}
  `;
  document.getElementById('app').innerHTML = shellHTML('/lists', main, 'Lists');
  bindShell('/lists');

  document.querySelectorAll('.list-card').forEach((card) => {
    const openCard = (e) => {
      if (e.target.closest('button')) return;
      const id = card.dataset.list;
      if (id && id !== 'unlisted') {
        state.listFilter = id;
        state.listFilterName = card.querySelector('h3')?.textContent.split('\n')[0]?.trim() || id;
      } else {
        state.listFilter = '';
      }
      location.hash = '#/reminders';
      renderReminders();
    };
    card.addEventListener('click', openCard);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCard(e); }
    });
  });
  document.querySelectorAll('[data-open-list]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('.list-card').click());
  });
  document.querySelectorAll('[data-new-list]').forEach((btn) => {
    btn.addEventListener('click', () => openListModal());
  });
  document.querySelectorAll('[data-edit-list]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const l = lists.find((x) => x.id === btn.dataset.editList);
      if (l) openListModal(l);
    });
  });
  document.querySelectorAll('[data-delete-list]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const l = lists.find((x) => x.id === btn.dataset.deleteList);
      if (!l) return;
      const drawer = openDrawer('Delete list', `
        <p style="margin-top:0">Delete <strong>${escapeHTML(l.name)}</strong>?</p>
        <p style="color:var(--danger);margin-bottom:0">The list is removed; its reminders stay and simply lose the list.</p>
      `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-danger" id="list-del-go">Delete list</button>`);
      drawer.querySelector('#list-del-go').addEventListener('click', async () => {
        try {
          await API.delete(`/api/lists/${l.id}`);
          closeDrawer();
          showToast('List deleted');
          renderLists();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });
  document.querySelectorAll('[data-pause]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await API.post(`/api/lists/${btn.dataset.pause}/pause`);
      showToast('List paused');
      renderLists();
    });
  });
  document.querySelectorAll('[data-resume]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await API.post(`/api/lists/${btn.dataset.resume}/resume`);
      showToast('List resumed');
      renderLists();
    });
  });
}

// openListModal creates a list, or edits one when passed.
function openListModal(existing) {
  const isEdit = !!existing;
  const drawer = openDrawer(isEdit ? 'Edit list' : 'New list', `
    <div class="field"><label for="list-name">Name</label><input id="list-name" value="${escapeHTML(existing?.name || '')}" required></div>
    <div class="field"><label for="list-color">Color</label><input id="list-color" type="color" value="${escapeHTML(existing?.color || '#7cacf8')}"></div>
  `, `<button class="btn" type="button" data-close-drawer>Cancel</button><button class="btn btn-primary" id="save-list">${isEdit ? 'Save' : 'Create'}</button>`);
  drawer.querySelector('#save-list').addEventListener('click', async () => {
    const name = document.getElementById('list-name').value.trim();
    if (!name) return showToast('Name required', 'error');
    try {
      if (isEdit) {
        await API.patch(`/api/lists/${existing.id}`, { name, color: document.getElementById('list-color').value });
        showToast('List saved');
      } else {
        await API.post('/api/lists', { name, color: document.getElementById('list-color').value });
        showToast('List created');
      }
      closeDrawer();
      renderLists();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
