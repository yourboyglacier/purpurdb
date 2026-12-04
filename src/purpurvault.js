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
import { EntityInventoryComponent, ItemStack, system, world } from "@minecraft/server";
import { openInternal } from "./purpurdb.js";
import { hash32, sleep, splitPages, validateNamespace } from "./utils.js";
const ENTITY_TYPE = "purpur:vault";
const SLOTS = 256;
const DIMENSIONS = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];
const registry = new Map();
function fingerprint(items) {
    let text = "";
    for (const item of items) {
        text += item ? `${item.typeId}*${item.amount}*${item.nameTag ?? ""}|` : "-|";
    }
    return hash32(text);
}
function containerOf(entity) {
    const inventory = entity.getComponent(EntityInventoryComponent.componentId);
    return inventory?.container;
}
function numberProp(entity, id) {
    const value = entity.getDynamicProperty(id);
    return typeof value === "number" ? value : undefined;
}
export class PurpurVault {
    constructor(namespace, options = {}) {
        this.clock = 0;
        this.dropped = 0;
        this.loaded = false;
        this.disposed = false;
        validateNamespace(namespace, "PurpurVault");
        const existing = registry.get(namespace);
        if (existing && !existing.disposed)
            return existing;
        this.namespace = namespace;
        this.tag = `purpurvault:${namespace}`;
        this.dimension = world.getDimension(options.dimension ?? "minecraft:overworld");
        this.location = options.location ?? { x: 8.5, y: this.dimension.heightRange.max - 4, z: 8.5 };
        this.waitTicks = Math.max(0, Math.floor(options.waitTicks ?? 1200));
        this.routes = openInternal(`__pv_${namespace}`, { flushEvery: 1 });
        this.stores = new Map();
        this.owner = new Map();
        this.missing = new Set();
        this.queue = [];
        registry.set(namespace, this);
        this.ready = this.boot();
        this.ready.catch((error) => console.warn(`[PurpurVault:${namespace}] failed to start: ${error}`));
    }
    get isReady() {
        return this.loaded;
    }
    get size() {
        this.assertReady();
        return this.routes.size;
    }
    get stats() {
        return {
            entries: this.routes.size,
            entities: this.stores.size - this.missing.size,
            missing: this.missing.size,
            dropped: this.dropped,
        };
    }
    has(key) {
        this.assertReady();
        return this.routes.has(key);
    }
    keys() {
        this.assertReady();
        return [...this.routes.keys()];
    }
    get(key) {
        this.assertReady();
        const store = this.owner.get(key);
        if (!store) {
            if (this.routes.has(key)) {
                throw new Error(`PurpurVault: "${key}" is inside storage entity #${this.routes.get(key)}, which isn't loaded right now`);
            }
            return undefined;
        }
        const entry = store.index.get(key);
        const container = containerOf(store.entity);
        const items = entry.slots.map((slot) => (slot < 0 ? undefined : container.getItem(slot)));
        return entry.array ? items : items[0];
    }
    set(key, value) {
        this.assertOpen();
        if (typeof key !== "string")
            throw new TypeError("PurpurVault: keys must be strings");
        const array = Array.isArray(value);
        const items = array ? value : [value];
        if (items.length === 0 || items.length > SLOTS)
            throw new RangeError(`PurpurVault: a key holds 1 to ${SLOTS} slots`);
        for (const item of items) {
            if (item !== undefined && !(item instanceof ItemStack))
                throw new TypeError("PurpurVault: values must be ItemStacks");
        }
        if (!array && items[0] === undefined)
            throw new TypeError("PurpurVault: value can't be empty");
        if (!this.loaded) {
            this.queue.push({ type: "set", key, items: items.map((item) => item?.clone()), array });
            return this;
        }
        this.write(key, items, array);
        return this;
    }
    delete(key) {
        this.assertOpen();
        if (!this.loaded) {
            this.queue.push({ type: "delete", key });
            return true;
        }
        return this.remove(key);
    }
    clear() {
        this.assertOpen();
        if (!this.loaded) {
            this.queue.push({ type: "clear" });
            return;
        }
        for (const store of this.stores.values()) {
            if (!store.entity)
                continue;
            const container = containerOf(store.entity);
            for (const slot of store.used)
                container?.setItem(slot);
            store.used.clear();
            store.index.clear();
            this.saveIndex(store);
        }
        this.owner.clear();
        this.routes.clear();
    }
    forgetMissing() {
        this.assertReady();
        let removed = 0;
        for (const [key, id] of [...this.routes.entries()]) {
            if (this.missing.has(id)) {
                this.routes.delete(key);
                removed++;
            }
        }
        for (const id of this.missing)
            this.stores.delete(id);
        this.missing.clear();
        return removed;
    }
    dispose() {
        if (this.disposed)
            return;
        if (this.intervalId !== undefined)
            system.clearRun(this.intervalId);
        this.routes.flush();
        this.disposed = true;
        if (registry.get(this.namespace) === this)
            registry.delete(this.namespace);
    }
    assertOpen() {
        if (this.disposed)
            throw new Error(`PurpurVault: "${this.namespace}" was disposed`);
    }
    assertReady() {
        this.assertOpen();
        if (!this.loaded)
            throw new Error(`PurpurVault: "${this.namespace}" isn't ready yet, await vault.ready first`);
    }
    tick() {
        this.clock = Math.max(this.clock + 1, Date.now());
        return this.clock;
    }
    async boot() {
        await this.keepLoaded();
        while (!this.chunkLoaded())
            await sleep(10, system.runTimeout.bind(system));
        const expected = new Set(this.routes.values());
        let waited = 0;
        let found = this.scan();
        while ([...expected].some((id) => !found.has(id)) && waited < this.waitTicks) {
            await sleep(20, system.runTimeout.bind(system));
            waited += 20;
            found = this.scan();
        }
        const claims = new Map();
        for (const entity of found.values()) {
            const store = this.adopt(entity);
            for (const [key, entry] of store.index) {
                const best = claims.get(key);
                if (!best || entry.time > best[1].time)
                    claims.set(key, [store, entry]);
            }
        }
        for (const store of this.stores.values()) {
            let changed = false;
            for (const key of [...store.index.keys()]) {
                if (claims.get(key)[0] !== store) {
                    this.freeEntry(store, key);
                    changed = true;
                }
            }
            if (changed)
                this.saveIndex(store);
        }
        for (const [key, id] of [...this.routes.entries()]) {
            const claim = claims.get(key);
            if (claim)
                continue;
            if (this.stores.has(id))
                this.routes.delete(key);
            else
                this.missing.add(id);
        }
        for (const [key, [store]] of claims) {
            this.owner.set(key, store);
            if (this.routes.get(key) !== store.id)
                this.routes.set(key, store.id);
        }
        for (const id of this.missing) {
            if (!this.stores.has(id))
                this.stores.set(id, { id, entity: undefined, index: new Map(), used: new Set(), rev: 0 });
        }
        if (this.missing.size > 0) {
            console.warn(`[PurpurVault:${this.namespace}] ${this.missing.size} storage entities are missing, their keys will come back when they load`);
        }
        this.loaded = true;
        for (const op of this.queue.splice(0)) {
            try {
                if (op.type === "set")
                    this.write(op.key, op.items, op.array);
                else if (op.type === "delete")
                    this.remove(op.key);
                else
                    this.clear();
            }
            catch (error) {
                console.warn(`[PurpurVault:${this.namespace}] queued ${op.type} failed: ${error}`);
            }
        }
        this.intervalId = system.runInterval(() => this.maintain(), 100);
    }
    async keepLoaded() {
        const id = `purpurvault_${this.namespace}`;
        const manager = world.tickingAreaManager;
        try {
            if (manager && typeof manager.createTickingArea === "function") {
                if (!manager.hasTickingArea?.(id)) {
                    await manager.createTickingArea(id, { dimension: this.dimension, from: this.location, to: this.location });
                }
                return;
            }
        }
        catch { }
        const { x, y, z } = this.location;
        const [bx, by, bz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
        try {
            this.dimension.runCommand(`tickingarea add ${bx} ${by} ${bz} ${bx} ${by} ${bz} ${id} true`);
        }
        catch { }
    }
    chunkLoaded() {
        try {
            return this.dimension.getBlock(this.location) !== undefined;
        }
        catch {
            return false;
        }
    }
    scan(only) {
        const best = new Map();
        for (const name of DIMENSIONS) {
            let entities;
            try {
                entities = world.getDimension(name).getEntities({ type: ENTITY_TYPE, tags: [this.tag] });
            }
            catch {
                continue;
            }
            for (const entity of entities) {
                const id = numberProp(entity, "pv:n");
                if (id === undefined) {
                    entity.remove();
                    continue;
                }
                if (only && !only.has(id)) {
                    const live = this.stores.get(id)?.entity;
                    if (live && live.isValid && live.id !== entity.id)
                        entity.remove();
                    continue;
                }
                const current = best.get(id);
                if (!current) {
                    best.set(id, entity);
                }
                else if ((numberProp(entity, "pv:rev") ?? 0) > (numberProp(current, "pv:rev") ?? 0)) {
                    current.remove();
                    best.set(id, entity);
                }
                else {
                    entity.remove();
                }
            }
        }
        return best;
    }
    adopt(entity) {
        const id = numberProp(entity, "pv:n");
        const store = { id, entity, index: this.readIndex(entity), used: new Set(), rev: numberProp(entity, "pv:rev") ?? 0 };
        const container = containerOf(entity);
        let changed = false;
        for (const [key, entry] of [...store.index]) {
            const clash = entry.slots.some((slot) => slot >= 0 && (slot >= SLOTS || store.used.has(slot)));
            const items = clash || !container ? [] : entry.slots.map((slot) => (slot < 0 ? undefined : container.getItem(slot)));
            if (clash || !container || fingerprint(items) !== entry.hash) {
                store.index.delete(key);
                this.dropped++;
                changed = true;
                continue;
            }
            for (const slot of entry.slots)
                if (slot >= 0)
                    store.used.add(slot);
            this.clock = Math.max(this.clock, entry.time);
        }
        if (container) {
            for (let slot = 0; slot < container.size; slot++) {
                if (!store.used.has(slot) && container.getItem(slot))
                    container.setItem(slot);
            }
        }
        this.stores.set(id, store);
        this.missing.delete(id);
        if (changed) {
            console.warn(`[PurpurVault:${this.namespace}] dropped entries in entity #${id} whose items didn't match`);
            this.saveIndex(store);
        }
        return store;
    }
    readIndex(entity) {
        const index = new Map();
        const pages = numberProp(entity, "pv:ic") ?? 0;
        let text = "";
        for (let page = 0; page < pages; page++) {
            const part = entity.getDynamicProperty(`pv:i${page}`);
            if (typeof part !== "string")
                return index;
            text += part;
        }
        if (!text)
            return index;
        try {
            const raw = JSON.parse(text);
            for (const key of Object.keys(raw)) {
                const [slots, array, time, hash] = raw[key];
                index.set(key, { slots, array: array === 1, time, hash });
            }
        }
        catch {
            console.warn(`[PurpurVault:${this.namespace}] index of an entity was unreadable`);
        }
        return index;
    }
    saveIndex(store) {
        const entity = store.entity;
        if (!entity)
            return;
        const raw = {};
        for (const [key, entry] of store.index)
            raw[key] = [entry.slots, entry.array ? 1 : 0, entry.time, entry.hash];
        const pages = splitPages(JSON.stringify(raw));
        const before = numberProp(entity, "pv:ic") ?? 0;
        for (let page = 0; page < pages.length; page++)
            entity.setDynamicProperty(`pv:i${page}`, pages[page]);
        for (let page = pages.length; page < before; page++)
            entity.setDynamicProperty(`pv:i${page}`, undefined);
        entity.setDynamicProperty("pv:ic", pages.length);
        store.rev++;
        entity.setDynamicProperty("pv:rev", store.rev);
    }
    freeEntry(store, key) {
        const entry = store.index.get(key);
        if (!entry)
            return;
        const container = store.entity ? containerOf(store.entity) : undefined;
        for (const slot of entry.slots) {
            if (slot < 0)
                continue;
            container?.setItem(slot);
            store.used.delete(slot);
        }
        store.index.delete(key);
    }
    spawnStore() {
        const next = world.getDynamicProperty(`pv:${this.namespace}:next`) ?? 0;
        const id = Math.max(next, ...this.stores.keys(), -1) + 1;
        world.setDynamicProperty(`pv:${this.namespace}:next`, id);
        const entity = this.dimension.spawnEntity(ENTITY_TYPE, this.location);
        entity.addTag(this.tag);
        entity.setDynamicProperty("pv:n", id);
        const store = { id, entity, index: new Map(), used: new Set(), rev: 0 };
        this.stores.set(id, store);
        this.saveIndex(store);
        return store;
    }
    pickStore(needed, current, reclaim) {
        if (current?.entity && SLOTS - current.used.size + reclaim >= needed)
            return current;
        for (const store of this.stores.values()) {
            if (!store.entity || store === current)
                continue;
            if (SLOTS - store.used.size >= needed)
                return store;
        }
        return this.spawnStore();
    }
    write(key, items, array) {
        const current = this.owner.get(key);
        const needed = items.filter((item) => item !== undefined).length;
        const reclaim = current ? current.index.get(key).slots.filter((slot) => slot >= 0).length : 0;
        const target = this.pickStore(needed, current, reclaim);
        const container = containerOf(target.entity);
        if (!container)
            throw new Error("PurpurVault: storage entity has no inventory, check entities/purpur_vault.json");
        if (current === target)
            this.freeEntry(current, key);
        const slots = [];
        let cursor = 0;
        for (const item of items) {
            if (!item) {
                slots.push(-1);
                continue;
            }
            while (target.used.has(cursor))
                cursor++;
            container.setItem(cursor, item);
            target.used.add(cursor);
            slots.push(cursor);
        }
        target.index.set(key, { slots, array, time: this.tick(), hash: fingerprint(items) });
        this.saveIndex(target);
        if (current && current !== target) {
            this.freeEntry(current, key);
            this.saveIndex(current);
        }
        this.owner.set(key, target);
        this.routes.set(key, target.id);
    }
    remove(key) {
        const store = this.owner.get(key);
        const known = this.routes.delete(key);
        if (!store)
            return known;
        this.freeEntry(store, key);
        this.saveIndex(store);
        this.owner.delete(key);
        return true;
    }
    maintain() {
        for (const store of this.stores.values()) {
            const entity = store.entity;
            if (!entity)
                continue;
            if (!entity.isValid) {
                store.entity = undefined;
                this.missing.add(store.id);
                for (const [key, owner] of this.owner)
                    if (owner === store)
                        this.owner.delete(key);
                continue;
            }
            const loc = entity.location;
            const far = Math.abs(loc.x - this.location.x) + Math.abs(loc.y - this.location.y) + Math.abs(loc.z - this.location.z) > 1;
            if (entity.dimension.id !== this.dimension.id || far) {
                try {
                    entity.teleport(this.location, { dimension: this.dimension });
                }
                catch { }
            }
        }
        if (this.missing.size === 0)
            return;
        const found = this.scan(this.missing);
        for (const [id, entity] of found) {
            const store = this.adopt(entity);
            let changed = false;
            for (const key of [...store.index.keys()]) {
                if (this.routes.get(key) === id)
                    this.owner.set(key, store);
                else {
                    this.freeEntry(store, key);
                    changed = true;
                }
            }
            if (changed)
                this.saveIndex(store);
            console.warn(`[PurpurVault:${this.namespace}] storage entity #${id} is back`);
        }
    }
}
