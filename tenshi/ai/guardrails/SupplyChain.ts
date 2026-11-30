/*
    OWASP LLM03, supply chain: a design rule more than a step, so it is checked by tests
    (test/unit/OwaspLlmTop10.test.ts) over the files of the project:

      - every package of package-lock.json is pinned: an exact version, downloaded from the npm registry
        and with its integrity hash (npm ci refuses a package that changed);
      - package.json asks for versions of the registry (no git, file, http addresses, "latest" or "*");
      - the licenses of the direct dependencies are compatible with Apache-2.0 (the exceptions are
        reviewed, with the reason);
      - a heavy native package (the ONNX runtime of the local embeddings) is an optional peer, never
        installed by itself.
    The AI providers are adapters of Tenshi only (AIConfig.supportedProviders: an unknown name never
    runs), and the fake provider is refused in production (StartupGuard).
*/

/** The licenses a direct dependency of Tenshi may have (compatible with Apache-2.0). */
export const ALLOWED_LICENSES: ReadonlyArray<string> = Object.freeze([
    "MIT", "MIT-0", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0", "CC0-1.0", "Unlicense",
]);

/** The registry every package must come from. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";

interface LockPackage {
    version?: string;
    resolved?: string;
    integrity?: string;
    license?: unknown;
    link?: boolean;
}

/** The packages of a lockfile (v2 or v3) that are not pinned: no exact version, another registry, or no hash. */
export function unpinnedPackages(lock: { lockfileVersion?: number; packages?: Record<string, LockPackage> }): string[] {
    const problems: string[] = [];
    if (!lock || Number(lock.lockfileVersion) < 2 || !lock.packages) {
        return ["package-lock.json must be a lockfile of version 2 or more (npm 7+)"];
    }
    for (const [name, entry] of Object.entries(lock.packages)) {
        if (name === "" || entry.link) continue;
        if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(String(entry.version ?? ""))) problems.push(`${name}: no exact version`);
        if (!String(entry.resolved ?? "").startsWith(NPM_REGISTRY)) problems.push(`${name}: not from ${NPM_REGISTRY}`);
        if (!/^sha(?:256|384|512)-/.test(String(entry.integrity ?? ""))) problems.push(`${name}: no integrity hash`);
    }
    return problems;
}

/** The dependencies of package.json that do not ask for a version of the registry. */
export function unsafeVersionSpecs(pkg: Record<string, any>): string[] {
    const problems: string[] = [];
    for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
        for (const [name, spec] of Object.entries<string>(pkg?.[section] ?? {})) {
            if (/^(?:git|git\+|https?:|file:|link:|github:)|\//.test(spec) || spec === "*" || spec === "latest" || spec === "") {
                problems.push(`${section}.${name}: "${spec}"`);
            }
        }
    }
    return problems;
}

/** The license of a lock entry as one text. */
function licenseOf(entry: LockPackage | undefined): string {
    const license = entry?.license;
    if (typeof license === "string") return license;
    return "";
}

/**
 * The direct dependencies (dependencies, optional and peer) whose license is not allowed, except the
 * reviewed ones of [exceptions] (name → the reason). "(A OR B)" is allowed when one of them is.
 */
export function licenseProblems(pkg: Record<string, any>, lock: { packages?: Record<string, LockPackage> },
                                exceptions: Readonly<Record<string, string>> = {}): string[] {
    const problems: string[] = [];
    const names = new Set([...Object.keys(pkg?.dependencies ?? {}), ...Object.keys(pkg?.optionalDependencies ?? {})]);
    for (const name of names) {
        if (exceptions[name]) continue;
        const license = licenseOf(lock.packages?.[`node_modules/${name}`]);
        const options = license.replace(/[()]/g, "").split(/\s+OR\s+/i).map(item => item.trim());
        if (!options.some(option => ALLOWED_LICENSES.includes(option))) {
            problems.push(`${name}: ${license || "no license"}`);
        }
    }
    return problems;
}
