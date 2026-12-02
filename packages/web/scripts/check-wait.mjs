/** Bounds a check step, including an unanswered DevTools command or HTTP request. */
export async function checkWait(step, run) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(step + ' did not finish in 20 s');

      reject(error);
      controller.abort(error);
    }, 20_000);
  });

  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
