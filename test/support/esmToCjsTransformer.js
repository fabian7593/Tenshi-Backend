/**
 * Jest transformer for the few ESM-only packages Tenshi loads from node_modules (@tus/*, unpdf).
 * It turns them into CommonJS, the module system of the test runner. The two uses of
 * import.meta in these packages are replaced by their CommonJS equivalents.
 */
const ts = require("typescript");

module.exports = {
    process(source, filename) {
        const prepared = source
            .replace(/import\.meta\.resolve\(/g, "((specifier) => require(\"url\").pathToFileURL(require.resolve(specifier)).href)(")
            .replace(/import\.meta\.url/g, "require(\"url\").pathToFileURL(__filename).href");
        const output = ts.transpileModule(prepared, {
            // A .mjs name would keep the ESM syntax
            fileName: filename.replace(/\.mjs$/, ".js"),
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, allowJs: true, esModuleInterop: true },
        });
        return { code: output.outputText };
    },
};
