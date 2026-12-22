// Tiny JSON-file store for subscriptions and seen incident ids.
// STRINGER has a handful of phones at most, so a file is plenty and keeps
// the server free of a database. Writes go to a temp file then rename, so a
// crash mid-write never leaves a corrupt file.

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const MAX_SEEN = 1000;

export class Store {
  constructor(dir, { maxSubscriptions = 25 } = {}) {
    this.dir = dir;
    this.file = join(dir, 'state.json');
    this.maxSubscriptions = maxSubscriptions;
    mkdirSync(dir, { recursive: true });
    this.state = { subscriptions: {}, seen: [] };
    if (existsSync(this.file)) {
      try { this.state = { ...this.state, ...JSON.parse(readFileSync(this.file, 'utf8')) }; }
      catch (e) { console.error('[store] could not read state, starting empty:', e.message); }
    }
    this.seenSet = new Set(this.state.seen);
  }

  save() {
    this.state.seen = [...this.seenSet].slice(-MAX_SEEN);
    this.seenSet = new Set(this.state.seen);
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }

  listSubscriptions() { return Object.values(this.state.subscriptions); }
  getSubscription(endpoint) { return this.state.subscriptions[endpoint] || null; }

  upsertSubscription(record) {
    const exists = !!this.state.subscriptions[record.subscription.endpoint];
    if (!exists && this.listSubscriptions().length >= this.maxSubscriptions) {
      throw Object.assign(new Error('Subscription limit reached'), { status: 429 });
    }
    const prev = this.state.subscriptions[record.subscription.endpoint] || {};
    this.state.subscriptions[record.subscription.endpoint] = {
      createdAt: prev.createdAt || new Date().toISOString(),
      ...record,
      // keep the last known location if this sync didn't include one
      location: record.location || prev.location || null,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return !exists;
  }

  removeSubscription(endpoint) {
    const had = !!this.state.subscriptions[endpoint];
    delete this.state.subscriptions[endpoint];
    if (had) this.save();
    return had;
  }

  hasSeenAny() { return this.seenSet.size > 0; }
  hasSeenWhere(pred) { for (const id of this.seenSet) if (pred(id)) return true; return false; }
  isSeen(id) { return this.seenSet.has(id); }
  markSeen(ids) { ids.forEach(id => this.seenSet.add(id)); this.save(); }
}
