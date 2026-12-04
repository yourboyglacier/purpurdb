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
export const PAGE_BYTES = 30000;
export function hash32(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}
const ASCII = /^[\x00-\x7f]*$/;
export function splitPages(text, maxBytes = PAGE_BYTES) {
    const length = text.length;
    if (length * 3 <= maxBytes)
        return [text];
    if (ASCII.test(text)) {
        if (length <= maxBytes)
            return [text];
        const pages = [];
        for (let i = 0; i < length; i += maxBytes)
            pages.push(text.slice(i, i + maxBytes));
        return pages;
    }
    const pages = [];
    let start = 0;
    let bytes = 0;
    let i = 0;
    while (i < length) {
        const c = text.charCodeAt(i);
        let width = 3;
        let step = 1;
        if (c < 0x80)
            width = 1;
        else if (c < 0x800)
            width = 2;
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < length) {
            const d = text.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) {
                width = 4;
                step = 2;
            }
        }
        if (bytes + width > maxBytes) {
            pages.push(text.slice(start, i));
            start = i;
            bytes = 0;
        }
        bytes += width;
        i += step;
    }
    pages.push(text.slice(start));
    return pages;
}
const NAMESPACE = /^[A-Za-z0-9_-]{1,32}$/;
export function validateNamespace(namespace, owner, allowInternal = false) {
    if (typeof namespace !== "string" || !NAMESPACE.test(namespace)) {
        throw new TypeError(`${owner}: namespace must be 1-32 characters of A-Z, a-z, 0-9, _ or -`);
    }
    if (!allowInternal && namespace.startsWith("__")) {
        throw new TypeError(`${owner}: namespaces starting with "__" are reserved`);
    }
    return namespace;
}
export function sleep(ticks, run) {
    return new Promise((resolve) => {
        run(() => resolve(), ticks);
    });
}
