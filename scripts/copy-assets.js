/**
 * Copies the non-TypeScript files the compiled app needs into build/, keeping their paths
 * (build/src/data/json, build/tenshi/templates, build/tenshi/data/json), so the same relative
 * paths of tenshi-config.json work for the sources and for the build.
 *
 * The configuration files are NOT copied: tenshi-config.json is found in the project folder,
 * and the production one is mounted or selected at runtime (TENSHI_CONFIG / NODE_ENV=production).
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const build = path.join(root, 'build');

const assets = [
    { from: 'src/data/json', extensions: ['.json'] },
    { from: 'tenshi/templates', extensions: ['.html'] },
    { from: 'tenshi/data/json', extensions: ['.json'] },
    // The prompt files of the registry (the ones of Tenshi and of the application)
    { from: 'tenshi/ai/prompts/seeds', extensions: ['.md'] },
    { from: 'src/prompts', extensions: ['.md'] },
];

let copied = 0;

function copyDir(relativeDir, extensions) {
    const source = path.join(root, relativeDir);
    if (!fs.existsSync(source)) return;

    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        const relativePath = path.join(relativeDir, entry.name);
        if (entry.isDirectory()) {
            copyDir(relativePath, extensions);
        } else if (extensions.includes(path.extname(entry.name).toLowerCase())) {
            const target = path.join(build, relativePath);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(root, relativePath), target);
            copied++;
        }
    }
}

for (const asset of assets) {
    copyDir(asset.from, asset.extensions);
}

console.log(`copy-assets: ${copied} files copied to build/`);
