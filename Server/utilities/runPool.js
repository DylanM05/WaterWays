/** Runs `task` on each item, with at most `concurrency` running at once. Rejects with the first error. */
async function runPool(items, concurrency, task) {
    let next = 0;
    const worker = async () => {
        while (next < items.length) await task(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, worker));
}

module.exports = { runPool };
