/**
 * Promise timeout shared by browser and server code. The optional unref keeps a
 * server process from staying alive only for a timeout timer.
 */
export function withTimeout<T>(promise: Promise<T>, timeout: number, label = "operation"): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${timeout}ms`)),
            timeout,
        );
        (timer as any).unref?.();
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}
