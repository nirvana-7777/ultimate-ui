/**
 * "Picture first": while a stream is being started, work that is not needed for it waits here
 * until the first frame is on screen (or a timeout passes, so nothing can get stuck).
 */
let up = false;
const waiters = new Set<() => void>();

export function pictureDown(): void {
  up = false;
}

export function pictureUp(): void {
  up = true;
  waiters.forEach((w) => w());
}

export function whenPicture(maxMs = 8000): Promise<void> {
  if (up) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, maxMs);
    waiters.add(done);
  });
}
