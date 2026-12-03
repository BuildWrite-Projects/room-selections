/* Room Selections — storage layer.
 *
 * The ONLY file that knows where data is kept. Screens call RSStore.create() and
 * use the returned object; nothing else talks to Supabase.
 *
 * Adding ?demo to the page address swaps in a pretend store kept in this browser,
 * so screens can be tried before the database exists. Demo data never leaves the
 * browser and no files are uploaded.
 */
(function () {
  'use strict';

  var CFG = window.RS_CONFIG || {};
  var DEMO = /[?&]demo\b/.test(location.search);
  var PLAN_LIST_COLS = 'id,job_id,team_id,name,kind,file_path,file_name,rotation_deg,sort,created_at';

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }
  function safeName(n) { return String(n || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80); }
  function check(res) { if (res.error) throw new Error(res.error.message); return res.data; }

  /* ---------- real store: Supabase ---------- */
  function supabaseStore() {
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error('The Supabase library did not load. Check your connection and reload.');
    }
    var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);
    var B = CFG.bucket;

    return {
      demo: false,
      client: function () { return sb; },   // for the shared Feedback button

      getSession: async function () { return (await sb.auth.getSession()).data.session; },
      onAuth: function (cb) { sb.auth.onAuthStateChange(function (_ev, s) { cb(s); }); },
      signIn: async function (email, password) {
        var r = await sb.auth.signInWithPassword({ email: email, password: password });
        if (r.error) throw new Error(r.error.message);
        return r.data.session;
      },
      signOut: function () { return sb.auth.signOut(); },

      listJobbookJobs: async function () {
        var rows = check(await sb.from('jobbook_jobs').select('id,book_id,data').eq('book_id', CFG.jobbookBook));
        return rows
          .filter(function (r) { return !(r.data && r.data.archived); })
          .map(function (r) { return { id: r.id, name: (r.data && r.data.name) || '(no name)', code: (r.data && r.data.code) || '' }; })
          .sort(function (a, b) { return a.name.localeCompare(b.name); });
      },

      listJobs: async function () {
        var rows = check(await sb.from('selections_jobs').select('*, selections_plans(count)')
          .eq('archived', false).order('created_at', { ascending: false }));
        return rows.map(function (j) {
          var c = j.selections_plans && j.selections_plans[0] ? j.selections_plans[0].count : 0;
          delete j.selections_plans;
          j.plan_count = c;
          return j;
        });
      },
      getJob: async function (id) {
        return check(await sb.from('selections_jobs').select('*').eq('id', id).maybeSingle());
      },
      createJob: async function (f) {
        var r = await sb.from('selections_jobs').insert({
          jobbook_job_id: f.jobbook_job_id, project_name: f.project_name,
          client_name: f.client_name, address: f.address
        }).select().single();
        if (r.error && r.error.code === '23505') throw new Error('That Job Book job already has a selections job.');
        return check(r);
      },
      updateJob: async function (id, f) {
        return check(await sb.from('selections_jobs').update(f).eq('id', id).select().single());
      },

      listPlans: async function (jobId) {
        return check(await sb.from('selections_plans').select(PLAN_LIST_COLS).eq('job_id', jobId)
          .order('sort').order('created_at'));
      },
      getPlan: async function (id) {
        return check(await sb.from('selections_plans').select('*').eq('id', id).maybeSingle());
      },
      addPlan: async function (job, p) {
        var id = uuid();
        var path = job.team_id + '/' + job.id + '/' + id + '/' + safeName(p.fileName);
        var up = await sb.storage.from(B).upload(path, p.file, { contentType: p.contentType, upsert: false });
        if (up.error) throw new Error('Upload failed: ' + up.error.message);
        var r = await sb.from('selections_plans').insert({
          id: id, job_id: job.id, team_id: job.team_id, name: p.name, kind: p.kind,
          file_path: path, file_name: p.fileName, geometry: p.geometry,
          rotation_deg: p.rotation_deg || 0, display_image: p.display_image || null
        }).select(PLAN_LIST_COLS).single();
        if (r.error) {
          await sb.storage.from(B).remove([path]);   // don't leave an orphan file behind
          throw new Error(r.error.message);
        }
        return r.data;
      },
      renamePlan: async function (id, name) {
        return check(await sb.from('selections_plans').update({ name: name }).eq('id', id).select(PLAN_LIST_COLS).single());
      },
      deletePlan: async function (plan) {
        check(await sb.from('selections_plans').delete().eq('id', plan.id));
        if (plan.file_path) await sb.storage.from(B).remove([plan.file_path]);
      },

      /* Client page: no login. One database function returns only this job's
         client-safe data, found by the code in the link. */
      clientJob: async function (token) {
        return check(await sb.rpc('selections_client_job', { p_token: token }));
      }
    };
  }

  /* ---------- demo store: this browser only ---------- */
  function demoStore() {
    var KEY = 'rs-demo-v1';
    var TEAM = '00000000-0000-4000-8000-000000000001';
    var JOBBOOK = [
      { id: 'demo-1', name: 'Smith kitchen remodel', code: 'RA-101' },
      { id: 'demo-2', name: 'Lake house new build', code: 'RA-102' },
      { id: 'demo-3', name: 'Jones primary bath', code: '' }
    ];
    function load() {
      try { var d = JSON.parse(localStorage.getItem(KEY)); if (d && d.jobs) return d; } catch (e) {}
      return { jobs: [], plans: [] };
    }
    function save(d) {
      try { localStorage.setItem(KEY, JSON.stringify(d)); }
      catch (e) { throw new Error('Demo storage is full in this browser.'); }
    }
    function later(v) { return new Promise(function (res) { setTimeout(function () { res(v); }, 120); }); }
    function token() { return uuid().replace(/-/g, '') + uuid().replace(/-/g, ''); }
    function listRow(p) { var c = Object.assign({}, p); delete c.geometry; delete c.display_image; return c; }

    return {
      demo: true,
      getSession: function () { return later({ user: { email: 'demo@example.test' } }); },
      onAuth: function () {},
      signIn: function () { return later({ user: { email: 'demo@example.test' } }); },
      signOut: function () { return later(); },

      listJobbookJobs: function () { return later(JOBBOOK.slice()); },
      listJobs: function () {
        var d = load();
        return later(d.jobs.filter(function (j) { return !j.archived; }).slice().reverse().map(function (j) {
          return Object.assign({}, j, { plan_count: d.plans.filter(function (p) { return p.job_id === j.id; }).length });
        }));
      },
      getJob: function (id) { return later(load().jobs.find(function (j) { return j.id === id; }) || null); },
      createJob: function (f) {
        var d = load();
        if (d.jobs.some(function (j) { return j.jobbook_job_id === f.jobbook_job_id; })) {
          return Promise.reject(new Error('That Job Book job already has a selections job.'));
        }
        var j = Object.assign({ id: uuid(), team_id: TEAM, client_token: token(), archived: false,
                                created_at: new Date().toISOString() }, f);
        d.jobs.push(j); save(d); return later(j);
      },
      updateJob: function (id, f) {
        var d = load(), j = d.jobs.find(function (x) { return x.id === id; });
        if (!j) return Promise.reject(new Error('Job not found.'));
        Object.assign(j, f); save(d); return later(j);
      },
      listPlans: function (jobId) {
        return later(load().plans.filter(function (p) { return p.job_id === jobId; }).map(listRow));
      },
      getPlan: function (id) { return later(load().plans.find(function (p) { return p.id === id; }) || null); },
      addPlan: function (job, p) {
        var d = load();
        var row = { id: uuid(), job_id: job.id, team_id: job.team_id, name: p.name, kind: p.kind,
                    file_path: null, file_name: p.fileName, geometry: p.geometry, rotation_deg: p.rotation_deg || 0,
                    display_image: p.display_image || null, sort: 0, created_at: new Date().toISOString() };
        d.plans.push(row); save(d); return later(listRow(row));
      },
      renamePlan: function (id, name) {
        var d = load(), p = d.plans.find(function (x) { return x.id === id; });
        if (p) { p.name = name; save(d); }
        return later(p ? listRow(p) : null);
      },
      deletePlan: function (plan) {
        var d = load();
        d.plans = d.plans.filter(function (p) { return p.id !== plan.id; });
        save(d); return later();
      },
      clientJob: function (tok) {
        var d = load(), j = d.jobs.find(function (x) { return x.client_token === tok && !x.archived; });
        if (!j) return later(null);
        return later({
          project_name: j.project_name, client_name: j.client_name,
          plans: d.plans.filter(function (p) { return p.job_id === j.id; }).map(function (p) {
            return { id: p.id, name: p.name, kind: p.kind, geometry: p.geometry,
                     rotation_deg: p.rotation_deg, display_image: p.display_image };
          })
        });
      }
    };
  }

  window.RSStore = {
    isDemo: DEMO,
    create: function () { return DEMO ? demoStore() : supabaseStore(); }
  };
})();
