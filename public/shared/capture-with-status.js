export async function captureWithStatus(record, waitForChange, sessionSignal, previousState) {
  if (sessionSignal.aborted) return {};
  const controller = new AbortController();
  const abort = () => controller.abort();
  sessionSignal.addEventListener('abort', abort, { once: true });
  let recording;
  let speechStarted = false;
  try {
    recording = Promise.resolve(record(controller.signal, () => { speechStarted = true; }));
    const first = await Promise.race([
      recording.then(input => ({ input })),
      waitForChange(controller.signal).then(result => ({ result })),
    ]);
    if (previousState === 'AWAITING_GUARDIAN' && first.result?.state === 'COOLING' && speechStarted) {
      // Let a spoken cancellation reach the wallet before playing the approval notice.
      const input = await recording;
      if (input && !sessionSignal.aborted) return { input };
    }
    return sessionSignal.aborted ? {} : first;
  } catch (error) {
    if (!sessionSignal.aborted) throw error;
    return {};
  } finally {
    abort();
    sessionSignal.removeEventListener('abort', abort);
    await recording?.catch(() => {});
  }
}
