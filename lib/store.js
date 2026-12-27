// Disk-backed blobs and share links.
//
// Blobs are working copies: the browser keeps the durable copy in IndexedDB and
// re-uploads on demand, so unshared files can be swept. Shares are kept until
// their owner removes them. Point DATA_DIR (or a Railway volume) at persistent
// storage, or links will not survive a redeploy.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const ID = /^[a-f0-9]{32}$/;
const newId = () => crypto.randomBytes(16).toString('hex');
const TTL = 48 * 3600_000;
const MAX_FILE = 100 * 1024 * 1024;
const MAX_TOTAL = (Number(process.env.STORE_MAX_MB) || 2048) * 1024 * 1024;

class Store {
  constructor(dir) {
    this.dir = dir;
    this.files = path.join(dir, 'files'); this.shares = path.join(dir, 'shares');
    fs.mkdirSync(this.files, { recursive: true }); fs.mkdirSync(this.shares, { recursive: true });
    this.persistent = !!(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH);
    this.sweep().catch(() => {});
    setInterval(() => this.sweep().catch(e => console.error('sweep:', e.message)), 30 * 60_000).unref();
  }

  async put(buffer, { mime = 'application/octet-stream', name = '', id = newId(), refs } = {}) {
    if (!ID.test(id)) throw new Error('Bad file id');
    if (buffer.length > MAX_FILE) throw Object.assign(new Error('File is larger than 100 MB'), { status: 413 });
    if (this.used != null && this.used + buffer.length > MAX_TOTAL) {
      await this.sweep();
      if (this.used + buffer.length > MAX_TOTAL) throw Object.assign(new Error('Server storage is full'), { status: 507 });
    }
    const meta = { id, mime, name: String(name).slice(0, 160), size: buffer.length, at: Date.now(), ...(refs && Object.keys(refs).length ? { refs } : {}) };
    const p = path.join(this.files, id);
    try { await fsp.writeFile(p, buffer, { flag: 'wx' }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      return (await this.stat(id)) || meta; // ids are immutable once written
    }
    await fsp.writeFile(p + '.json', JSON.stringify(meta));
    this.used = (this.used || 0) + buffer.length;
    return meta;
  }
  async stat(id) {
    if (!ID.test(id || '')) return null;
    try { return JSON.parse(await fsp.readFile(path.join(this.files, id + '.json'), 'utf8')); } catch { return null; }
  }
  filePath(id) { return path.join(this.files, id); }
  async read(id) { return (await this.stat(id)) ? fsp.readFile(this.filePath(id)) : null; }

  async createShare(data) {
    const id = newId(), token = newId();
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await fsp.writeFile(path.join(this.shares, id + '.json'), JSON.stringify({ ...data, id, tokenHash, at: Date.now() }));
    return { id, token };
  }
  async getShare(id) {
    if (!ID.test(id || '')) return null;
    try { const s = JSON.parse(await fsp.readFile(path.join(this.shares, id + '.json'), 'utf8')); return s; } catch { return null; }
  }
  async deleteShare(id, token) {
    const s = await this.getShare(id);
    if (!s) return false;
    const h = crypto.createHash('sha256').update(String(token || '')).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(h), Buffer.from(s.tokenHash))) return false;
    await fsp.unlink(path.join(this.shares, id + '.json'));
    return true;
  }

  async sweep() {
    const keep = new Set();
    for (const f of await fsp.readdir(this.shares)) {
      try { (JSON.parse(await fsp.readFile(path.join(this.shares, f), 'utf8')).files || []).forEach(x => keep.add(x)); } catch {}
    }
    let used = 0;
    for (const f of await fsp.readdir(this.files)) {
      if (f.endsWith('.json')) continue;
      const m = await this.stat(f);
      if (m && (keep.has(f) || Date.now() - m.at < TTL)) { used += m.size; continue; }
      if (!m) { // a write still in flight has no metadata yet
        const st = await fsp.stat(path.join(this.files, f)).catch(() => null);
        if (st && Date.now() - st.mtimeMs < 60_000) continue;
      }
      await fsp.rm(path.join(this.files, f), { force: true });
      await fsp.rm(path.join(this.files, f + '.json'), { force: true });
    }
    this.used = used;
  }
}

module.exports = { Store, ID, newId, MAX_FILE };
