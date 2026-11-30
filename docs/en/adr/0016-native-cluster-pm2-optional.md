# 0016. Native Node cluster; pm2 is optional

**Status:** accepted

## Context

Production runs several processes sharing a port (to use all CPUs and to reload without downtime). The common tool is **pm2**, which Tenshi used. But pm2 is licensed **AGPL-3.0**, and Tenshi is **Apache-2.0**. Shipping pm2 as a direct dependency of an Apache-2.0 framework is a license concern for companies that adopt it, even when it runs as a separate program.

## Decision

- `pm2` is **not a dependency** of Tenshi. It is removed from `package.json` and the lockfile (nothing imported it).
- `scripts/cluster.js` looks for `pm2` (and `pm2-runtime`) in the **PATH**. If found (someone installed it globally with `npm i -g pm2`), it uses it with `ecosystem.config.js`. If not, it starts the **native cluster** (`scripts/native-cluster.js`), built on Node's `cluster` module with no dependency.
- Native cluster: `TENSHI_INSTANCES` workers (default 2, maximum the number of CPUs), each with `NODE_APP_INSTANCE` 0..N-1 (the first one runs the cron jobs); a worker that dies is restarted with growing waits and the supervisor gives up after 5 failures in under 5 seconds; **ordered shutdown** (SIGTERM, or a `shutdown` message on Windows, then SIGKILL after the timeout); **rolling reload** one worker at a time on Linux and macOS (SIGUSR2; not on Windows). `TENSHI_CLUSTER_MODE=native` forces it.
- Without pm2 the native cluster runs in the **foreground** (no daemon). Under Docker or systemd that is what is wanted; for a background service use systemd.
- The Docker image has `ARG WITH_PM2=true` (installs pm2 globally). `--build-arg WITH_PM2=false` produces an image without pm2 that runs the native cluster. The default command is `node scripts/cluster.js runtime`, which now runs 2 processes by default (`TENSHI_INSTANCES=1` for one).

## Alternatives considered

- **Keep pm2 as a dependency.** Simplest, but carries the AGPL question for every adopter.
- **Only the native cluster.** Removes choice; some teams already standardize on pm2.
- **Docker/Kubernetes only (one process per container).** Valid, and still possible with `TENSHI_INSTANCES=1`, but not everyone deploys that way.

## Consequences

- No license surprise in `npm ci`; the choice of pm2 belongs to whoever deploys.
- The native mode has fewer features (no daemon, no reload on Windows). The commands `cluster:status`, `cluster:stop` and `cluster:reload` explain what is going on when pm2 is absent.
- The Docker image was not built in the development environment of this change; build it once in your CI.

## Related guides and tests

- [Deployment](../DEPLOYMENT.md), [Configuration](../CONFIGURATION.md), [Queue and jobs](../modules/queue-and-jobs.md)
- `test/unit/NativeCluster.test.ts` (`the native cluster`, `scripts/cluster.js: pm2 when it is installed, the native cluster when it is not`), `scripts/cluster.js`, `scripts/native-cluster.js`
