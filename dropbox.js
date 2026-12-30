// Dropbox as a sync folder. Uses Dropbox's sign-in for apps with no server (PKCE, no app secret),
// and the "copy this code" variant, so there is no redirect back to the app.
// Only the vault's own app folder is touched, and only ciphertext is sent.
const Dropbox = (() => {
  const hooks = { time: null };
  const AUTH = 'https://www.dropbox.com/oauth2/authorize', TOKEN = 'https://api.dropboxapi.com/oauth2/token';
  const API = 'https://api.dropboxapi.com/2/', CONTENT = 'https://content.dropboxapi.com/2/';
  const te = new TextEncoder(), td = new TextDecoder();
  const b64url = u8 => VN.b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const offline = () => new Error('Dropbox could not be reached. Check the connection.');

  async function begin(appKey) {
    const verifier = b64url(VN.rand(48));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(verifier))));
    const url = AUTH + '?' + new URLSearchParams({ client_id: appKey, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline' });
    return { verifier, url };
  }
  async function form(body) {
    let res;
    try { res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }); }
    catch (e) { throw offline(); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Dropbox did not accept that (' + (j.error_description || j.error || res.status) + ').');
    return j;
  }
  const finish = (appKey, verifier, code) => form({ code: code.trim(), grant_type: 'authorization_code', code_verifier: verifier, client_id: appKey });

  function client(appKey, refreshToken, first) {
    let access = first && first.access_token, exp = first ? Date.now() + ((first.expires_in || 3600) - 60) * 1000 : 0;
    async function token() {
      if (!access || Date.now() > exp) {
        const j = await form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey });
        access = j.access_token; exp = Date.now() + ((j.expires_in || 3600) - 60) * 1000;
      }
      return access;
    }
    async function call(url, init, retry = true) {
      const tok = await token(); let res;
      try { res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + tok } }); } catch (e) { throw offline(); }
      if (res.status === 401 && retry) { access = null; return call(url, init, false); }
      if (res.status === 401) throw new Error('Dropbox no longer accepts this device. Connect Dropbox again in Settings.');
      if (res.status === 429 || res.status >= 500) throw new Error('Dropbox is busy. Sync will try again shortly.');
      return res;
    }
    // Dropbox wants this header in plain ASCII
    const arg = o => JSON.stringify(o).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const tag = async res => String((await res.json().catch(() => ({}))).error_summary || res.status);
    const rpc = (name, body) => call(API + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    async function revOf(path) {
      const res = await rpc('files/get_metadata', { path });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/not_found')) return null; throw new Error('Dropbox refused the request (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the request (' + res.status + ').');
      return (await res.json()).rev || null;
    }
    async function download(path) {
      const res = await call(CONTENT + 'files/download', { method: 'POST', headers: { 'Dropbox-API-Arg': arg({ path }) } });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/not_found')) return null; throw new Error('Dropbox refused the download (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the download (' + res.status + ').');
      return new Uint8Array(await res.arrayBuffer());
    }
    async function upload(path, bytes, mode) {
      const res = await call(CONTENT + 'files/upload', { method: 'POST', body: bytes,
        headers: { 'Dropbox-API-Arg': arg({ path, mode, mute: true, strict_conflict: true }), 'Content-Type': 'application/octet-stream' } });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/conflict')) return false; throw new Error('Dropbox refused the upload (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the upload (' + res.status + ').');
      const j = await res.json().catch(() => ({})); if (hooks.time && j && j.server_modified) hooks.time(Date.parse(j.server_modified));      // Dropbox's idea of the time
      return true;
    }
    async function folders() {
      const out = [];
      let res = await rpc('files/list_folder', { path: '' });
      for (;;) {
        if (!res.ok) throw new Error('Dropbox refused the request (' + (await tag(res)) + ').');
        const j = await res.json();
        for (const e of j.entries || []) if (e['.tag'] === 'folder' && !e.name.startsWith('_')) out.push(e.name);      // folders starting with _ are not vaults
        if (!j.has_more) return out;
        res = await rpc('files/list_folder/continue', { cursor: j.cursor });
      }
    }
    // a plain folder of small files, used as a meeting point where this account's devices leave each other notes
    async function list(path) {
      const out = []; let res = await rpc('files/list_folder', { path });
      for (;;) {
        if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/not_found')) return []; throw new Error('Dropbox refused the request (' + t + ').'); }
        if (!res.ok) throw new Error('Dropbox refused the request (' + res.status + ').');
        const j = await res.json();
        for (const e of j.entries || []) if (e['.tag'] === 'file') out.push({ name: e.name, modified: Date.parse(e.server_modified) || 0 });
        if (!j.has_more) return out;
        res = await rpc('files/list_folder/continue', { cursor: j.cursor });
      }
    }
    function box(dir) {
      const root = '/' + dir + '/';
      return { list: () => list('/' + dir), get: name => download(root + name),
        put: async (name, bytes) => { if (!(await upload(root + name, bytes, 'overwrite'))) throw new Error('Dropbox refused the upload.'); },
        del: name => rpc('files/delete_v2', { path: root + name }).then(() => {}, () => {}) };
    }
    function remote(vaultId) {
      const root = '/' + vaultId + '/';
      return {
        peekRev: () => revOf(root + 'index.json'),
        // ask for the current version first, then fetch exactly that version, so the two can never disagree
        readIndex: async () => {
          const rev = await revOf(root + 'index.json');
          if (!rev) return { index: null, rev: null };
          const bytes = await download('rev:' + rev);
          if (!bytes) return { index: null, rev: null };
          return { index: JSON.parse(td.decode(bytes)), rev };
        },
        writeIndex: (index, rev) => upload(root + 'index.json', te.encode(JSON.stringify(index)), rev ? { '.tag': 'update', update: rev } : 'add'),
        getFile: name => download(root + name),
        putFile: async (name, bytes) => { if (!(await upload(root + name, bytes, 'overwrite'))) throw new Error('Dropbox refused the upload.'); },
        delFile: async name => { await rpc('files/delete_v2', { path: root + name }); },
      };
    }
    return { remote, folders, box };
  }
  return { begin, finish, client, hooks };
})();
if (typeof module !== 'undefined') module.exports = Dropbox;
