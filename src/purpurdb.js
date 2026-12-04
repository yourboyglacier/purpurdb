/*

githhub link soon

MIT License

Copyright (c) 2026 yourboyglacier

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
import { system, world } from "@minecraft/server";
import { hash32, splitPages, validateNamespace } from "./utils.js";
const ROOT = "pdb:";
const VERSION = 1;
const DEFAULT_SHARDS = 32;
const registry = new Map();
let internalOpen = false;
function writeMany(values) {
    const bulk = world.setDynamicProperties;
    if (typeof bulk === "function") {
        bulk.call(world, values);
        return;
    }
    for (const id in values)
        world.setDynamicProperty(id, values[id]);
}
function readString(id) {
    const value = world.getDynamicProperty(id);
    return typeof value === "string" ? value : undefined;
}
export function openInternal(namespace, options) {
    internalOpen = true;
    try {
        return new PurpurDB(namespace, options);
    }
    finally {
        internalOpen = false;
    }
}
export class PurpurDB {
    constructor(namespace, options = {}) {
        this.disposed = false;
        validateNamespace(namespace, "PurpurDB", internalOpen);
        const existing = registry.get(namespace);
        if (existing && !existing.disposed)
            return existing;
        const requested = options.shards;
        if (requested !== undefined && (!Number.isInteger(requested) || requested < 1 || requested > 4096)) {
            throw new RangeError("PurpurDB: shards must be an integer from 1 to 4096");
        }
        this.namespace = namespace;
        this.prefix = `${ROOT}${namespace}:`;
        this.flushEvery = Math.max(0, Math.floor(options.flushEvery ?? 20));
        this.budgetMs = Math.max(1, options.budgetMs ?? 2);
        this.store = new Map();
        this.encoded = new Map();
        this.dirty = new Set();
        this.headers = new Map();
        this.load(requested);
        registry.set(namespace, this);
        if (this.flushEvery > 0) {
            this.intervalId = system.runInterval(() => this.tick(), this.flushEvery);
        }
        const signal = system.beforeEvents?.shutdown;
        if (signal && typeof signal.subscribe === "function") {
            this.shutdownSignal = signal;
            this.shutdownHandler = signal.subscribe(() => {
                try {
                    this.flush();
                }
                catch (error) {
                    console.warn(`[PurpurDB:${this.namespace}] shutdown save failed: ${error}`);
                }
            });
        }
    }
    static namespaces() {
        const found = new Set();
        for (const id of world.getDynamicPropertyIds()) {
            if (id.startsWith(ROOT) && id.endsWith(":meta")) {
                const ns = id.slice(ROOT.length, -5);
                if (!ns.startsWith("__"))
                    found.add(ns);
            }
        }
        return [...found];
    }
    static drop(namespace) {
        validateNamespace(namespace, "PurpurDB", true);
        const open = registry.get(namespace);
        if (open)
            open.dispose(false);
        const prefix = `${ROOT}${namespace}:`;
        for (const id of world.getDynamicPropertyIds()) {
            if (id.startsWith(prefix))
                world.setDynamicProperty(id, undefined);
        }
    }
    get size() {
        return this.store.size;
    }
    get pending() {
        return this.dirty.size;
    }
    get shards() {
        return this.shardCount;
    }
    get isDisposed() {
        return this.disposed;
    }
    has(key) {
        return this.store.has(key);
    }
    get(key) {
        return this.store.get(key);
    }
    set(key, value) {
        this.assertOpen();
        if (typeof key !== "string")
            throw new TypeError("PurpurDB: keys must be strings");
        const text = JSON.stringify(value);
        if (text === undefined)
            throw new TypeError(`PurpurDB: value for "${key}" can't be stored as JSON`);
        this.store.set(key, value);
        this.encoded.set(key, text);
        const shard = this.shardOf(key);
        this.shardKeys[shard].add(key);
        this.dirty.add(shard);
        return this;
    }
    update(key, updater, fallback) {
        const current = this.store.has(key) ? this.store.get(key) : fallback;
        const result = updater(current);
        const next = (result === undefined ? current : result);
        this.set(key, next);
        return next;
    }
    delete(key) {
        this.assertOpen();
        if (!this.store.delete(key))
            return false;
        this.encoded.delete(key);
        const shard = this.shardOf(key);
        this.shardKeys[shard].delete(key);
        this.dirty.add(shard);
        return true;
    }
    clear() {
        this.assertOpen();
        for (let i = 0; i < this.shardCount; i++) {
            if (this.shardKeys[i].size > 0 || this.headers.has(i))
                this.dirty.add(i);
            this.shardKeys[i].clear();
        }
        this.store.clear();
        this.encoded.clear();
    }
    keys() {
        return this.store.keys();
    }
    values() {
        return this.store.values();
    }
    entries() {
        return this.store.entries();
    }
    forEach(callback) {
        for (const [key, value] of this.store)
            callback(value, key, this);
    }
    [Symbol.iterator]() {
        return this.store.entries();
    }
    flush() {
        let written = 0;
        for (const shard of this.dirty) {
            this.dirty.delete(shard);
            if (this.writeShard(shard))
                written++;
        }
        return written;
    }
    dispose(save = true) {
        if (this.disposed)
            return;
        if (save)
            this.flush();
        if (this.intervalId !== undefined)
            system.clearRun(this.intervalId);
        if (this.shutdownSignal && this.shutdownHandler) {
            try {
                this.shutdownSignal.unsubscribe(this.shutdownHandler);
            }
            catch { }
        }
        this.disposed = true;
        if (registry.get(this.namespace) === this)
            registry.delete(this.namespace);
    }
    assertOpen() {
        if (this.disposed)
            throw new Error(`PurpurDB: "${this.namespace}" was disposed`);
    }
    shardOf(key) {
        return hash32(key) % this.shardCount;
    }
    headerId(shard) {
        return `${this.prefix}h${shard}`;
    }
    pageId(shard, gen, page) {
        return `${this.prefix}${shard}.${gen}.${page}`;
    }
    load(requested) {
        const metaText = readString(`${this.prefix}meta`);
        let meta;
        if (metaText) {
            try {
                meta = JSON.parse(metaText);
            }
            catch {
                console.warn(`[PurpurDB:${this.namespace}] meta was unreadable, rebuilding it`);
            }
        }
        const stored = meta && Number.isInteger(meta.s) && meta.s > 0 ? meta.s : undefined;
        const loadCount = stored ?? requested ?? DEFAULT_SHARDS;
        this.shardCount = loadCount;
        this.shardKeys = Array.from({ length: loadCount }, () => new Set());
        for (let shard = 0; shard < loadCount; shard++) {
            const header = readString(this.headerId(shard));
            if (!header)
                continue;
            const [gen, pages] = header.split(".").map(Number);
            let text = "";
            let broken = false;
            for (let page = 0; page < pages; page++) {
                const part = readString(this.pageId(shard, gen, page));
                if (part === undefined) {
                    broken = true;
                    break;
                }
                text += part;
            }
            if (broken) {
                console.warn(`[PurpurDB:${this.namespace}] shard ${shard} is missing pages and was skipped`);
                continue;
            }
            let records;
            try {
                records = JSON.parse(text);
            }
            catch {
                console.warn(`[PurpurDB:${this.namespace}] shard ${shard} could not be parsed and was skipped`);
                continue;
            }
            this.headers.set(shard, [gen, pages]);
            for (const key of Object.keys(records)) {
                const value = records[key];
                this.store.set(key, value);
                this.encoded.set(key, JSON.stringify(value));
                this.shardKeys[shard].add(key);
            }
        }
        const target = requested ?? loadCount;
        if (target !== loadCount)
            this.reshard(target);
        else
            this.sweep();
        world.setDynamicProperty(`${this.prefix}meta`, JSON.stringify({ v: VERSION, s: this.shardCount }));
    }
    reshard(count) {
        for (const id of world.getDynamicPropertyIds()) {
            if (id.startsWith(this.prefix) && id !== `${this.prefix}meta`)
                world.setDynamicProperty(id, undefined);
        }
        this.headers.clear();
        this.dirty.clear();
        this.shardCount = count;
        this.shardKeys = Array.from({ length: count }, () => new Set());
        for (const key of this.store.keys())
            this.shardKeys[this.shardOf(key)].add(key);
        for (let i = 0; i < count; i++) {
            if (this.shardKeys[i].size > 0)
                this.writeShard(i);
        }
    }
    sweep() {
        const live = new Set([`${this.prefix}meta`]);
        for (const [shard, [gen, pages]] of this.headers) {
            live.add(this.headerId(shard));
            for (let page = 0; page < pages; page++)
                live.add(this.pageId(shard, gen, page));
        }
        for (const id of world.getDynamicPropertyIds()) {
            if (id.startsWith(this.prefix) && !live.has(id))
                world.setDynamicProperty(id, undefined);
        }
    }
    writeShard(shard) {
        const old = this.headers.get(shard);
        const keys = this.shardKeys[shard];
        try {
            if (keys.size === 0) {
                if (old) {
                    world.setDynamicProperty(this.headerId(shard), undefined);
                    for (let page = 0; page < old[1]; page++)
                        world.setDynamicProperty(this.pageId(shard, old[0], page), undefined);
                    this.headers.delete(shard);
                }
                return true;
            }
            const parts = [];
            for (const key of keys)
                parts.push(`${JSON.stringify(key)}:${this.encoded.get(key)}`);
            const pages = splitPages(`{${parts.join(",")}}`);
            const gen = old ? old[0] ^ 1 : 0;
            const batch = {};
            for (let page = 0; page < pages.length; page++)
                batch[this.pageId(shard, gen, page)] = pages[page];
            batch[this.headerId(shard)] = `${gen}.${pages.length}`;
            writeMany(batch);
            if (old) {
                for (let page = 0; page < old[1]; page++)
                    world.setDynamicProperty(this.pageId(shard, old[0], page), undefined);
            }
            this.headers.set(shard, [gen, pages.length]);
            return true;
        }
        catch (error) {
            console.warn(`[PurpurDB:${this.namespace}] failed to save shard ${shard}: ${error}`);
            return false;
        }
    }
    tick() {
        if (this.dirty.size === 0)
            return;
        const budget = this.budgetMs * Math.min(4, 1 + Math.floor(this.dirty.size / 16));
        const start = Date.now();
        for (const shard of this.dirty) {
            this.dirty.delete(shard);
            this.writeShard(shard);
            if (Date.now() - start >= budget)
                break;
        }
    }
}
