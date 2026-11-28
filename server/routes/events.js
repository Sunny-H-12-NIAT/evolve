export function createEvents() {
  const clients = new Set();
  return {
    emit(type, data) {
      const message = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
      for (const client of clients) client.write(message);
    },
    subscribe(res) {
      res.set({
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write(': ready\n\n');
      clients.add(res);
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 20_000);
      heartbeat.unref();
      res.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
      });
    },
  };
}
