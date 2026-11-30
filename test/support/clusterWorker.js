// A tiny worker for the tests of the native cluster (scripts/native-cluster.js): it says which NODE_APP_INSTANCE
// it got, says "ready" like the app does, and ends when it is asked to (message or signal) or when told to crash.
if (process.env.CLUSTER_TEST_FAIL === '1') process.exit(2);
process.on('message', message => {
    if (message === 'shutdown') process.exit(0);
    if (message === 'crash') process.exit(3);
});
process.on('SIGTERM', () => process.exit(0));
setInterval(() => undefined, 1000);
process.send({ instance: process.env.NODE_APP_INSTANCE, pid: process.pid });
process.send('ready');