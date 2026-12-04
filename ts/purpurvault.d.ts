import { ItemStack, Vector3 } from "@minecraft/server";
export type VaultValue = ItemStack | (ItemStack | undefined)[];
export interface PurpurVaultOptions {
    dimension?: string;
    location?: Vector3;
    waitTicks?: number;
}
export interface PurpurVaultStats {
    entries: number;
    entities: number;
    missing: number;
    dropped: number;
}
export declare class PurpurVault {
    readonly namespace: string;
    readonly ready: Promise<void>;
    private dimension;
    private location;
    private waitTicks;
    private tag;
    private routes;
    private stores;
    private owner;
    private missing;
    private queue;
    private clock;
    private dropped;
    private loaded;
    private disposed;
    private intervalId;
    constructor(namespace: string, options?: PurpurVaultOptions);
    get isReady(): boolean;
    get size(): number;
    get stats(): PurpurVaultStats;
    has(key: string): boolean;
    keys(): string[];
    get(key: string): VaultValue | undefined;
    set(key: string, value: VaultValue): this;
    delete(key: string): boolean;
    clear(): void;
    forgetMissing(): number;
    dispose(): void;
    private assertOpen;
    private assertReady;
    private tick;
    private boot;
    private keepLoaded;
    private chunkLoaded;
    private scan;
    private adopt;
    private readIndex;
    private saveIndex;
    private freeEntry;
    private spawnStore;
    private pickStore;
    private write;
    private remove;
    private maintain;
}
