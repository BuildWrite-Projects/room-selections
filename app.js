/* Room Selections — admin app: screens and navigation.
 * Talks only to RSStore (data), PlanView (drawing) and RSImport (reading files).
 *
 * Screens (address after #):
 *   #/                       jobs list
 *   #/new                    new job from a Job Book job
 *   #/job/<id>               job details, client link, plans, Import plan
 *   #/job/<id>/plan/<planId> full-screen plan view
 */
(function () {
  'use strict';

  var S = null, session = null, navSeq = 0, planView = null;
  var view = document.getElementById('view');
  var ACCEPT = '.zip,application/zip,image/png,image/jpeg';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function errorBox(msg) { return '<div class="error">' + esc(msg) + '</div>'; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2400);
  }
  function sheet(html) {
    var w = document.createElement('div');
    w.className = 'sheet-wrap';
    w.innerHTML = '<div class="sheet">' + html + '</div>';
    document.body.appendChild(w);
    var api = { el: w, body: w.firstChild, close: function () { w.remove(); } };
    w.addEventListener('click', function (e) { if (e.target === w && !w.dataset.busy) api.close(); });
    return api;
  }
  function clientLink(job) {
    return new URL('client.html', location.href).href + (S.demo ? '?demo' : '') + '#' + job.client_token;
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    return Promise.resolve(false);
  }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  /* ---------- start and routing ---------- */
  async function start() {
    try { S = RSStore.create(); }
    catch (e) { view.innerHTML = errorBox(e.message); return; }
    if (S.demo) $('#banner').innerHTML = '<div class="banner">Demo mode: pretend data kept in this browser only. Nothing is saved to the database.</div>';
    // Shared Feedback button (same feedback.js as Job Book, Field Measure, Receipt Run).
    if (window.BWFeedback) BWFeedback.mount({ app: 'room-selections', into: $('header.top'), before: $('#account'),
      client: function () { return S.client ? S.client() : null; }, version: '2026-12-02' });
    try { session = await S.getSession(); } catch (e) { session = null; }
    S.onAuth(function (s) { var was = !!session; session = s; if (!!s !== was) route(); });
    window.addEventListener('hashchange', route);
    route();
  }

  function route() {
    navSeq++;
    if (planView) { planView.destroy(); planView = null; }
    document.body.classList.remove('full');
    renderAccount();
    if (!session) return showSignIn();
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    if (parts[0] === 'new') return showNewJob();
    if (parts[0] === 'job' && parts[1]) {
      if (parts[2] === 'plan' && parts[3]) return showPlan(parts[1], parts[3]);
      return showJob(parts[1]);
    }
    return showJobs();
  }

  function renderAccount() {
    var b = $('#account');
    b.hidden = !session;
    if (session && session.user && session.user.email) b.textContent = session.user.email.split('@')[0];
  }
  $('#account').onclick = function () {
    var s = sheet('<h3>Signed in</h3><div class="muted">' + esc(session && session.user ? session.user.email : '') + '</div>' +
      '<div class="row mt"><button class="btn danger" id="out">Sign out</button><button class="btn" id="cx">Cancel</button></div>');
    $('#cx', s.el).onclick = s.close;
    $('#out', s.el).onclick = async function () { s.close(); await S.signOut(); session = null; route(); };
  };

  /* ---------- sign in ---------- */
  function showSignIn() {
    view.innerHTML =
      '<h2>Sign in</h2><p class="muted">Use the same email and password as Job Book and Field Measure.</p>' +
      '<form id="f"><label class="field"><span>Email</span><input type="email" id="em" autocomplete="username" required></label>' +
      '<label class="field"><span>Password</span><input type="password" id="pw" autocomplete="current-password" required></label>' +
      '<div id="err"></div><button class="btn primary" type="submit">Sign in</button></form>';
    $('#f').onsubmit = async function (e) {
      e.preventDefault();
      var btn = this.querySelector('button');
      btn.disabled = true; $('#err').innerHTML = '';
      try { session = await S.signIn($('#em').value.trim(), $('#pw').value); route(); }
      catch (err) { $('#err').innerHTML = errorBox(err.message); btn.disabled = false; }
    };
  }

  /* ---------- jobs list ---------- */
  async function showJobs() {
    var nav = navSeq;
    view.innerHTML = '<div class="row between"><h2>Jobs</h2><a class="btn primary" href="#/new">New job</a></div>' +
      '<div id="list" class="muted mt">Loading…</div>';
    var jobs;
    try { jobs = await S.listJobs(); }
    catch (e) { if (nav === navSeq) $('#list').innerHTML = errorBox('Could not load jobs: ' + e.message); return; }
    if (nav !== navSeq) return;
    if (!jobs.length) {
      $('#list').innerHTML = '<p>No selections jobs yet.</p><p>Tap <b>New job</b> to start one from a Job Book job.</p>';
      return;
    }
    $('#list').className = 'mt';
    $('#list').innerHTML = jobs.map(function (j) {
      var who = [j.client_name, j.address].filter(Boolean).join(' · ');
      return '<a class="card" href="#/job/' + esc(j.id) + '"><div class="t">' + esc(j.project_name) + '</div>' +
        (who ? '<div class="s">' + esc(who) + '</div>' : '') +
        '<div class="s">' + plural(j.plan_count || 0, 'plan') + '</div></a>';
    }).join('');
  }

  /* ---------- new job ---------- */
  async function showNewJob() {
    var nav = navSeq;
    view.innerHTML = '<a class="back" href="#/">‹ Jobs</a><h2>New job</h2><div id="body" class="muted">Loading Job Book jobs…</div>';
    var jb, existing;
    try { var r = await Promise.all([S.listJobbookJobs(), S.listJobs()]); jb = r[0]; existing = r[1]; }
    catch (e) { if (nav === navSeq) $('#body').innerHTML = errorBox('Could not load Job Book jobs: ' + e.message); return; }
    if (nav !== navSeq) return;
    var linked = {};
    existing.forEach(function (j) { linked[j.jobbook_job_id] = true; });
    var free = jb.filter(function (j) { return !linked[j.id]; });
    var body = $('#body');
    body.className = '';
    if (!free.length) {
      body.innerHTML = '<p>Every open Roberts &amp; Associates job in Job Book already has a selections job.</p>' +
        '<p class="muted">Add the job in Job Book first, then come back here.</p>';
      return;
    }
    body.innerHTML =
      '<p class="muted">Pick the Roberts &amp; Associates job from Job Book, then add the client details.</p>' +
      '<form id="f"><label class="field"><span>Job Book job</span><select id="jb" required><option value="">Choose a job…</option>' +
      free.map(function (j) { return '<option value="' + esc(j.id) + '">' + esc(j.name) + (j.code ? ' (' + esc(j.code) + ')' : '') + '</option>'; }).join('') +
      '</select></label>' +
      '<label class="field"><span>Client name</span><input type="text" id="cn" autocomplete="off"></label>' +
      '<label class="field"><span>Address</span><input type="text" id="ad" autocomplete="off"></label>' +
      '<div id="err"></div><button class="btn primary" type="submit">Create job</button></form>';
    $('#f').onsubmit = async function (e) {
      e.preventDefault();
      var pick = free.find(function (j) { return j.id === $('#jb').value; });
      if (!pick) { $('#err').innerHTML = errorBox('Choose a Job Book job.'); return; }
      var btn = this.querySelector('button[type=submit]');
      btn.disabled = true; $('#err').innerHTML = '';
      try {
        var job = await S.createJob({ jobbook_job_id: pick.id, project_name: pick.name,
                                      client_name: $('#cn').value.trim(), address: $('#ad').value.trim() });
        location.hash = '#/job/' + job.id;
      } catch (err) { $('#err').innerHTML = errorBox(err.message); btn.disabled = false; }
    };
  }

  /* ---------- job page ---------- */
  async function showJob(id) {
    var nav = navSeq;
    view.innerHTML = '<a class="back" href="#/">‹ Jobs</a><div id="body" class="muted">Loading…</div>';
    var job, plans;
    try { var r = await Promise.all([S.getJob(id), S.listPlans(id)]); job = r[0]; plans = r[1]; }
    catch (e) { if (nav === navSeq) $('#body').innerHTML = errorBox('Could not load this job: ' + e.message); return; }
    if (nav !== navSeq) return;
    if (!job) { $('#body').innerHTML = errorBox('This job was not found.'); return; }

    var who = [job.client_name, job.address].filter(Boolean).join(' · ');
    var body = $('#body');
    body.className = '';
    body.innerHTML =
      '<h2>' + esc(job.project_name) + '</h2>' +
      '<div class="muted">' + (who ? esc(who) : 'No client details yet') + '</div>' +
      '<div class="row wrap mt"><button class="btn small" id="edit">Edit details</button>' +
      '<button class="btn small" id="copy">Copy client link</button>' +
      '<a class="btn small" id="open" target="_blank" rel="noopener">Open client view</a></div>' +
      '<h3>Plans</h3><div id="plans"></div>' +
      '<button class="import' + (plans.length ? ' compact' : '') + '" id="imp">Import plan' +
      '<span>A Lagarsoft .zip, or a PNG/JPG of a SketchUp top view</span></button>' +
      '<input type="file" id="file" accept="' + ACCEPT + '" hidden>';

    $('#plans').innerHTML = plans.length
      ? plans.map(function (p) {
          return '<a class="card" href="#/job/' + esc(job.id) + '/plan/' + esc(p.id) + '"><div class="t">' + esc(p.name) + '</div>' +
            '<div class="s">' + (p.kind === 'scan' ? 'Lagarsoft scan' : 'Image') + (p.file_name ? ' · ' + esc(p.file_name) : '') + '</div></a>';
        }).join('')
      : '<p class="muted">No plans yet. Import a Lagarsoft scan or a SketchUp top-view image.</p>';

    var link = clientLink(job);
    $('#open').href = link;
    $('#copy').onclick = function () {
      copyText(link).then(function (ok) {
        if (ok) toast('Client link copied');
        else { var s = sheet('<h3>Client link</h3><p class="muted">Copy this link and send it to the client.</p>' +
          '<input type="text" readonly value="' + esc(link) + '"><div class="row mt"><button class="btn" id="cx">Close</button></div>');
          $('#cx', s.el).onclick = s.close; $('input', s.el).select(); }
      });
    };
    $('#edit').onclick = function () { editDetails(job); };
    $('#imp').onclick = function () { $('#file').click(); };
    $('#file').onchange = function () {
      var f = this.files && this.files[0];
      this.value = '';
      if (f) importFile(job, f);
    };
  }

  function editDetails(job) {
    var s = sheet('<h3>Job details</h3>' +
      '<label class="field"><span>Project name</span><input type="text" id="pn" value="' + esc(job.project_name) + '"></label>' +
      '<label class="field"><span>Client name</span><input type="text" id="cn" value="' + esc(job.client_name) + '"></label>' +
      '<label class="field"><span>Address</span><input type="text" id="ad" value="' + esc(job.address) + '"></label>' +
      '<div id="err"></div><div class="row"><button class="btn primary" id="save">Save</button><button class="btn" id="cx">Cancel</button></div>');
    $('#cx', s.el).onclick = s.close;
    $('#save', s.el).onclick = async function () {
      var pn = $('#pn', s.el).value.trim();
      if (!pn) { $('#err', s.el).innerHTML = errorBox('Project name can\'t be blank.'); return; }
      this.disabled = true;
      try {
        await S.updateJob(job.id, { project_name: pn, client_name: $('#cn', s.el).value.trim(), address: $('#ad', s.el).value.trim() });
        s.close(); route();
      } catch (e) { $('#err', s.el).innerHTML = errorBox(e.message); this.disabled = false; }
    };
  }

  /* ---------- import ---------- */
  async function importFile(job, file) {
    var s = sheet('<h3>Reading ' + esc(file.name) + '…</h3>');
    s.el.dataset.busy = '1';
    var data;
    try { data = await RSImport.readFile(file); }
    catch (e) {
      delete s.el.dataset.busy;
      s.body.innerHTML = '<h3>Couldn\'t use that file</h3>' + errorBox(e.message) + '<button class="btn" id="ok">OK</button>';
      $('#ok', s.el).onclick = s.close;
      return;
    }
    delete s.el.dataset.busy;
    var summary = data.kind === 'scan'
      ? 'Lagarsoft scan · ' + data.geometry.entities.length + ' shapes'
      : 'Image · ' + data.geometry.w + ' × ' + data.geometry.h + ' px';
    s.body.innerHTML = '<h3>Add plan</h3><div class="muted">' + esc(summary) + '</div>' +
      '<label class="field"><span>Plan name</span><input type="text" id="pn" value="' + esc(data.name) + '"></label>' +
      '<div id="err"></div><div class="row"><button class="btn primary" id="save">Save plan</button><button class="btn" id="cx">Cancel</button></div>';
    $('#cx', s.el).onclick = s.close;
    $('#save', s.el).onclick = async function () {
      var btn = this, name = $('#pn', s.el).value.trim() || data.name;
      btn.disabled = true; btn.textContent = 'Saving…'; s.el.dataset.busy = '1';
      try {
        var plan = await S.addPlan(job, Object.assign({}, data, { name: name }));
        s.close();
        location.hash = '#/job/' + job.id + '/plan/' + plan.id;
      } catch (e) {
        delete s.el.dataset.busy; btn.disabled = false; btn.textContent = 'Save plan';
        $('#err', s.el).innerHTML = errorBox(e.message);
      }
    };
  }

  /* ---------- plan view ---------- */
  function chip(parent, label, on, onChange, color) {
    var lab = document.createElement('label');
    lab.className = 'chip';
    var cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = on;
    cb.onchange = function () { onChange(cb.checked); };
    lab.appendChild(cb);
    if (color) { var sw = document.createElement('span'); sw.className = 'swatch'; sw.style.background = color; lab.appendChild(sw); }
    lab.appendChild(document.createTextNode(label));
    parent.appendChild(lab);
  }

  async function showPlan(jobId, planId) {
    var nav = navSeq;
    document.body.classList.add('full');
    var back = '<a class="back" style="margin:0" href="#/job/' + esc(jobId) + '">‹ Job</a>';
    view.innerHTML = '<div class="planbar">' + back + '<div class="name muted">Loading…</div></div><div class="stage" id="stage"></div>';
    var plan;
    try { plan = await S.getPlan(planId); }
    catch (e) { if (nav === navSeq) $('#stage').innerHTML = errorBox('Could not load this plan: ' + e.message); return; }
    if (nav !== navSeq) return;
    if (!plan) { $('#stage').innerHTML = errorBox('This plan was not found.'); return; }

    $('.planbar').innerHTML = back + '<div class="name">' + esc(plan.name) + '</div>' +
      '<button class="btn small" id="ren">Rename</button><button class="btn small danger" id="del">Delete</button>' +
      '<div class="chips" id="chips" style="width:100%"></div>';
    var stage = $('#stage');
    planView = PlanView.create(stage, plan);
    var hint = document.createElement('div');
    hint.className = 'hint'; hint.textContent = 'Drag to move · pinch or scroll to zoom';
    stage.appendChild(hint);

    var chips = $('#chips');
    if (plan.kind === 'scan') {
      chip(chips, 'Straighten', true, function (on) { planView.setStraighten(on); });
      planView.layers().forEach(function (L) { chip(chips, L.label, L.on, function (on) { planView.setLayer(L.key, on); }, L.color); });
    }
    var fit = document.createElement('button');
    fit.className = 'btn small'; fit.textContent = 'Fit';
    fit.onclick = function () { planView.fit(); };
    chips.appendChild(fit);

    $('#ren').onclick = function () {
      var s = sheet('<h3>Rename plan</h3><label class="field"><span>Plan name</span><input type="text" id="pn" value="' + esc(plan.name) + '"></label>' +
        '<div id="err"></div><div class="row"><button class="btn primary" id="save">Save</button><button class="btn" id="cx">Cancel</button></div>');
      $('#cx', s.el).onclick = s.close;
      $('#save', s.el).onclick = async function () {
        var name = $('#pn', s.el).value.trim();
        if (!name) return;
        this.disabled = true;
        try { await S.renamePlan(plan.id, name); plan.name = name; $('.planbar .name').textContent = name; s.close(); }
        catch (e) { $('#err', s.el).innerHTML = errorBox(e.message); this.disabled = false; }
      };
    };
    $('#del').onclick = async function () {
      if (!confirm('Delete the plan "' + plan.name + '"? This removes the plan and its original file. It can\'t be undone.')) return;
      try { await S.deletePlan(plan); location.hash = '#/job/' + jobId; }
      catch (e) { toast('Could not delete: ' + e.message); }
    };
  }

  // Small hook so the import can be tested without a file picker.
  window.RSApp = { importFile: importFile, getStore: function () { return S; } };

  start();
})();
