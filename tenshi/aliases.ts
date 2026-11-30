/**
 * Registers the module aliases (@TenshiJS, @index, @modules...) relative to this file, so the
 * same code runs from the TypeScript sources (ts-node) and from the compiled build (node build/...).
 * It must be the first import of every entry file (src/server.ts, tenshi/cli/*, tenshi/seeds/*).
 *
 * The aliases are the same as "paths" in tsconfig.json and "moduleNameMapper" in jest.config.js.
 */
import path from 'path';
import moduleAlias = require('module-alias');

// <project> when running the sources, <project>/build when running the compiled code
const root = path.resolve(__dirname, '..');

moduleAlias.addAliases({
    'tenshi': path.join(root, 'tenshi'),
    '@TenshiJS': path.join(root, 'tenshi'),
    '@index': path.join(root, 'src'),
    '@modules': path.join(root, 'src', 'modules'),
    '@entity': path.join(root, 'src', 'entity'),
    '@data': path.join(root, 'src', 'data', 'json'),
});
