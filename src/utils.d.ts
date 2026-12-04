export declare const PAGE_BYTES = 30000;
export declare function hash32(text: string): number;
export declare function splitPages(text: string, maxBytes?: number): string[];
export declare function validateNamespace(namespace: unknown, owner: string, allowInternal?: boolean): string;
export declare function sleep(ticks: number, run: (cb: () => void, ticks: number) => unknown): Promise<void>;
