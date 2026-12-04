# PurpurDB

**v1.0.0** · A fast, crash-safe database for the Minecraft Bedrock Script API, by **yourboyglacier**.

PurpurDB comes with two stores:

- **`PurpurDB`** – saves JSON data (player stats, profiles, configs, settings) in world dynamic properties. Records are hashed into a fixed number of **shards**, so 2,000 records end up in 65 properties instead of 2,000.
- **`PurpurVault`** – saves real `ItemStack`s (enchantments, names, lore, durability, books, filled shulkers, everything) inside invisible storage entities. No structures, no commands per item.

Both have a `Map`-style API (`get`, `set`, `has`, `delete`, `keys`, ...), zero dependencies, and ship as JavaScript with TypeScript sources and `.d.ts` types. Requires `@minecraft/server` **2.0.0** or newer.

---

## Install

1. Copy the `src/` folder into your behavior pack's `scripts/` folder and rename it to `purpurdb/`.
2. Using the vault? Also copy `entities/purpur_vault.json` into your behavior pack's `entities/` folder.
3. Open your stores inside `worldLoad` (dynamic properties can't be read before it fires).

```js
import { world } from "@minecraft/server";
import { PurpurDB, PurpurVault } from "./purpurdb/index.js";

let players, kits;

world.afterEvents.worldLoad.subscribe(async () => {
    players = new PurpurDB("players");
    kits = new PurpurVault("kits");
    await kits.ready;
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!initialSpawn) return;
    if (!players.has(player.id)) players.set(player.id, { coins: 0, kills: 0, joined: Date.now() });
});
```

> Use `player.id` as the key, not `player.name`. Gamertags can change.

### TypeScript

The TypeScript sources are in `ts/`. Run `npm install` then `npm run build` and they compile into `src/` (JS + `.d.ts`). If your pack is written in TypeScript you can also import straight from `ts/index.ts`.

---

## PurpurDB

```js
const players = new PurpurDB("players");

players.set(player.id, { coins: 50, kills: 2 });

const data = players.get(player.id);

players.update(player.id, (d) => {
    d.coins += 10;
});

players.update(player.id, (d) => ({ ...d, kills: d.kills + 1 }));

players.update(player.id, (d) => { d.coins++; }, { coins: 0, kills: 0 });

for (const [id, d] of players) console.log(id, d.coins);
```

`get` returns the live object. If you change it directly, call `set` (or use `update`) afterwards, otherwise the change is never saved.

### API

| Member | Description |
| --- | --- |
| `new PurpurDB(namespace, options?)` | Opens a store. Opening the same namespace twice returns the same instance. |
| `get(key)` | The value, or `undefined`. |
| `set(key, value)` | Saves a value. Throws right away if it can't be stored as JSON (`BigInt`, circular objects, functions). |
| `update(key, fn, fallback?)` | Runs `fn` on the current value (or `fallback`), saves the returned value or the mutated one. |
| `has(key)` / `delete(key)` / `clear()` | Same as `Map`. |
| `keys()` / `values()` / `entries()` / `forEach()` / `for...of` | Iterate records. |
| `size` | Number of records. |
| `pending` | Number of shards waiting to be written. |
| `shards` | Current shard count. |
| `flush()` | Writes every pending shard now. |
| `dispose(save = true)` | Stops the save timer and closes the store. |
| `PurpurDB.namespaces()` | Lists every namespace saved in the world. |
| `PurpurDB.drop(namespace)` | Deletes a namespace and all of its data. |

### Options

```js
new PurpurDB("players", {
    shards: 32,
    flushEvery: 20,
    budgetMs: 2,
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `shards` | `32` | How many shards records are spread over. More shards = smaller writes per change, but more properties. Changing it later reshards the data automatically on next load. |
| `flushEvery` | `20` | Ticks between background saves. `0` disables the timer (only `flush()` and shutdown save). |
| `budgetMs` | `2` | Time per tick spent writing. Scales up to 4x on its own when many shards are waiting. |

### Rules

- Namespaces are 1–32 characters of `A-Z a-z 0-9 _ -`. Names starting with `__` are reserved (the vault uses them).
- Keys can be any string, including emoji, unicode and characters like `\u0000`. They're stored inside JSON, not as property names.
- Values must be JSON: objects, arrays, strings, numbers, booleans, `null`. `Map`, `Set`, `Date` and class instances lose their type.
- One namespace per feature (`players`, `clans`, `settings`) is better than one giant store, each shard only rewrites its own records.
- Everything lives in script memory. Keep total data in the tens of MB, not hundreds.

---

## PurpurVault

```js
const kits = new PurpurVault("kits");
await kits.ready;

kits.set("starter", [sword, undefined, bread]);
kits.set("reward", diamond);

kits.get("starter");
kits.get("reward");

const inv = player.getComponent("inventory").container;
const backup = [];
for (let i = 0; i < inv.size; i++) backup.push(inv.getItem(i));
kits.set(`backup:${player.id}`, backup);
```

You get back exactly the shape you saved: one item, or an array with empty slots kept as `undefined`. One key holds up to 256 slots.

### API

| Member | Description |
| --- | --- |
| `new PurpurVault(namespace, options?)` | Opens a vault. Same namespace returns the same instance. |
| `ready` | Promise that resolves once the storage entities are loaded and checked. |
| `isReady` | `true` after `ready` resolved. |
| `get(key)` | `ItemStack`, array, or `undefined`. |
| `set(key, value)` | Saves an `ItemStack` or an array of `ItemStack \| undefined`. |
| `has(key)` / `delete(key)` / `clear()` / `keys()` / `size` | Same as `Map`. |
| `stats` | `{ entries, entities, missing, dropped }` |
| `forgetMissing()` | Gives up on missing storage entities and removes their keys. Returns how many were removed. |
| `dispose()` | Stops the vault. |

Before `ready` resolves, `set`, `delete` and `clear` are queued and applied once the vault loads. `get`, `has`, `keys` and `size` throw until then.

### Options

```js
new PurpurVault("kits", {
    dimension: "minecraft:overworld",
    location: { x: 8.5, y: 316, z: 8.5 },
    waitTicks: 1200,
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `dimension` | `minecraft:overworld` | Where the storage entities live. |
| `location` | center of chunk `0, 0`, 4 blocks under the build limit | Where the storage entities sit. Don't build there. |
| `waitTicks` | `1200` | How long the vault waits on boot for storage entities that haven't loaded yet. |

### Where the items are

Items live in `purpur:vault` entities (256 slots each) tagged `purpurvault:<namespace>`. They're invisible, can't take damage, can't be pushed, have no gravity and are teleported back if anything moves them. A ticking area keeps their chunk loaded. **If you have a script that removes entities, skip `purpur:vault`.**

If a storage entity is missing (unloaded, moved to another dimension, removed), its keys stay in the vault and `get` throws for them until it shows up again. The vault searches every dimension every 5 seconds and picks it back up on its own. `stats.missing` tells you how many are gone right now.

---

## How it works

**PurpurDB.** Every key is hashed (FNV-1a) into one of `shards` buckets. A change only marks its shard dirty, and a background timer writes dirty shards within a small time budget per tick, so it never freezes the server. Each shard is written as a fresh generation of pages (max 30,000 UTF-8 bytes each, split safely around emoji), the shard header flips to the new generation, then the old pages are removed. All of that happens in the same tick, so an autosave always sees either the full old shard or the full new one, never half of each. Values are validated and serialized when you `set` them, so flushing is just joining strings. Leftover or orphaned properties are cleaned up on load. When the world shuts down, every pending shard is saved.

**PurpurVault.** Each storage entity keeps its **own index** in its own dynamic properties. An entity's inventory and its dynamic properties are saved together, so the items and the index describing them can never get out of sync after a crash. Every entry also carries a fingerprint of its items (type, amount, name) and a timestamp. On boot the vault:

1. Waits for its chunk, then finds its storage entities in every dimension.
2. Removes stale duplicate copies (the one with the highest revision wins).
3. Checks every entry against its fingerprint and drops entries that don't match (`stats.dropped`).
4. If the same key shows up in two entities, the newest timestamp wins.
5. Clears any slot that no entry points to.

A small internal PurpurDB namespace (`__pv_<namespace>`) remembers which entity each key belongs to, which is how the vault knows a key exists even while its entity is missing.

---

## Performance

Both stores were tested on the same Bedrock server, with the same pack and the same data, so the only thing that changes is the storage. Write and updates include the time it takes to actually save the data.

What matters most in a real pack is updates: player data changes all the time, and every key you have is something the game has to save on each autosave. That's what PurpurDB is built around: 2,000 records live in 65 keys instead of 2,000.

### 2,000 records of 100 bytes

|                        | Write     | Updates   | Keys   |
| ---------------------- | --------- | --------- | ------ |
| **PurpurDB**           | **43 ms** | **41 ms** | **65** |
| Raw dynamic properties | 96 ms     | 113 ms    | 2,000  |

PurpurDB writes about 2.2x faster and updates about 2.8x faster than raw dynamic properties, while using about 30x fewer keys.

### Items

200 keys of one item each:

|                 | Save   |
| --------------- | ------ |
| **PurpurVault** | 305 ms |

Times change with hardware, so take the absolute numbers as a reference. The comparison is what counts. Reopen times and bigger loads will be added in a future update.

---

## Changelog

### v1.0.0 – Initial release

- `PurpurDB`: sharded JSON storage in world dynamic properties, crash-safe generation writes, auto-resharding, `update()`, `namespaces()`, `drop()`.
- `PurpurVault`: `ItemStack` storage in `purpur:vault` entities with per-entity indexes, fingerprint checks and missing-entity recovery.
- TypeScript sources and `.d.ts` types.

---

## Project layout

```
PurpurDB/
├── entities/
│   └── purpur_vault.json
├── src/
│   ├── index.js / index.d.ts
│   ├── purpurdb.js / purpurdb.d.ts
│   ├── purpurvault.js / purpurvault.d.ts
│   └── utils.js / utils.d.ts
├── ts/
│   ├── index.ts
│   ├── purpurdb.ts
│   ├── purpurvault.ts
│   └── utils.ts
├── LICENSE
├── package.json
├── tsconfig.json
└── README.md
```

---

## License

MIT © 2026 yourboyglacier. See [LICENSE](LICENSE).
