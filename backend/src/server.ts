import { app } from './app.js';

const port = process.env.PORT || 3100;

const server = app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});

// Docker sends SIGTERM on `docker stop`; without a handler the process
// waits out the 10s timeout and gets SIGKILLed mid-request.
function shutdown() {
  console.log('Shutting down gracefully...');
  server.close(() => process.exit(0));
  // Drain deadline: force-exit if connections refuse to close.
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
