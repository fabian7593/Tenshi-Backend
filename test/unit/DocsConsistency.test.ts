import fs from 'fs';
import path from 'path';

/*
    DocsConsistency: the documentation cannot drift from the code.
      - every key of tenshi-config.json (and of its sections) is described in docs/en/CONFIGURATION.md;
      - every module that comes with Tenshi is named in the "Modules covered" line of a guide;
      - every guide of docs/en/core and docs/en/modules has the same eight headings, in the same order,
        and the previous / next line at the bottom;
      - every internal link of every Markdown file points to a file (and a heading) that exists;
      - every test file named in the docs exists;
      - nothing private is written in the docs (machine paths, work notes, keys);
      - the version of package.json is the one the CHANGELOG announces;
      - Spanish and English have the same files and the same shape (switched on with CHECK_SPANISH).
*/

/** The Spanish translation (docs/es and README.es.md) is checked once it exists: set this to true. */
const CHECK_SPANISH = true;

const ROOT = path.resolve(__dirname, '../..');
const DOCS = path.join(ROOT, 'docs');

const GUIDE_HEADINGS = [
    '## Contents',
    '## 1. What it is and what it is for',
    '## 2. A small, complete example',
    '## 3. How it works inside',
    '## 4. Why it was built this way',
    '## 5. What it protects',
    '## 6. Study the tests',
    '## 7. For interviews',
    '## 8. Try it yourself',
];

function listFiles(dir: string, ext: RegExp): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return listFiles(full, ext);
        return ext.test(entry.name) ? [full] : [];
    });
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(file, 'utf8');
const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');

/** The Markdown files of the repository that are documentation (English docs, root files, ADRs). */
function documentFiles(): string[] {
    const roots = ['README.md', 'README.es.md', 'CHANGELOG.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'CLAUDE.md', 'AGENTS.md']
        .map(name => path.join(ROOT, name)).filter(file => fs.existsSync(file));
    return [...roots, ...listFiles(DOCS, /\.md$/)];
}

/** The same anchor GitHub makes for a heading. */
function anchorOf(heading: string): string {
    return heading.trim().toLowerCase()
        .replace(/`/g, '')
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

function anchorsOf(file: string): Set<string> {
    const anchors = new Set<string>();
    for (const line of withoutFences(read(file)).split(/\r?\n/)) {
        const match = /^#{1,6}\s+(.*)$/.exec(line);
        if (match) anchors.add(anchorOf(match[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')));
    }
    return anchors;
}

function withoutFences(text: string): string {
    return text.replace(/```[\s\S]*?```/g, '');
}

function guides(language: string): string[] {
    return [...listFiles(path.join(DOCS, language, 'core'), /\.md$/), ...listFiles(path.join(DOCS, language, 'modules'), /\.md$/)];
}

describe('Documentation: configuration', () => {
    const config = JSON.parse(read(path.join(ROOT, 'tenshi-config.json'))) as Record<string, unknown>;
    const doc = read(path.join(DOCS, 'en', 'CONFIGURATION.md'));

    it('describes every section and every key of the first level of each section', () => {
        const missing: string[] = [];
        for (const [section, value] of Object.entries(config)) {
            if (section === '//' || section.startsWith('$')) continue;
            if (!doc.includes(section)) missing.push(section);
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                for (const key of Object.keys(value as Record<string, unknown>)) {
                    if (key === '//') continue;
                    if (!doc.includes(key)) missing.push(`${section}.${key}`);
                }
            }
        }
        expect(missing).toEqual([]);
    });
});

describe('Documentation: modules', () => {
    function moduleNames(): string[] {
        const names: string[] = [];
        for (const file of listFiles(path.join(ROOT, 'tenshi', 'builtin'), /Module\.ts$/)) {
            const match = /defineModule\(\{\s*name:\s*["']([a-z_]+)["']/.exec(read(file));
            if (match) names.push(match[1]);
        }
        return names;
    }

    it('finds the built-in modules', () => {
        expect(moduleNames().length).toBeGreaterThanOrEqual(25);
    });

    it('has a guide for every module (its name is in a "Modules covered" line)', () => {
        const covered = new Set<string>();
        for (const file of guides('en')) {
            const line = read(file).split(/\r?\n/).find(text => text.startsWith('> **Modules covered:**')) ?? '';
            for (const match of line.matchAll(/`([a-z_]+)`/g)) covered.add(match[1]);
        }
        const missing = moduleNames().filter(name => !covered.has(name));
        expect(missing).toEqual([]);
    });
});

describe('Documentation: the shape of a guide', () => {
    const files = guides('en');

    it('finds the guides', () => {
        expect(files.length).toBeGreaterThanOrEqual(24);
    });

    it.each(files.map(file => [rel(file), file]))('%s has the template headings in order', (_name, file) => {
        const headings = read(file).split(/\r?\n/).filter(line => /^## /.test(line)).map(line => line.trim());
        expect(headings).toEqual(GUIDE_HEADINGS);
    });

    it.each(files.map(file => [rel(file), file]))('%s has a title, the modules line and the previous / next line', (_name, file) => {
        const lines = read(file).split(/\r?\n/);
        expect(lines[0]).toMatch(/^# \S/);
        expect(lines.some(line => line.startsWith('> **Modules covered:**'))).toBe(true);
        const last = lines.filter(line => line.trim() !== '').pop() ?? '';
        expect(last).toMatch(/^\*\*Previous:\*\* \[.+\]\(.+\) · \*\*Next:\*\* \[.+\]\(.+\) · \*\*Index:\*\* \[.+\]\(.+\)$/);
    });
});

describe('Documentation: links and references', () => {
    const files = documentFiles();

    it('has an index of the guides and the README of the project', () => {
        expect(fs.existsSync(path.join(DOCS, 'en', 'README.md'))).toBe(true);
        expect(fs.existsSync(path.join(ROOT, 'README.md'))).toBe(true);
    });

    it('every internal link points to a file and a heading that exist', () => {
        const broken: string[] = [];
        const spanishWaiting = !CHECK_SPANISH && !fs.existsSync(path.join(DOCS, 'es'));
        for (const file of files) {
            const text = withoutCode(read(file));
            for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
                const target = match[1];
                if (/^(https?:|mailto:)/.test(target)) continue;
                const [targetPath, anchor] = target.split('#');
                const resolved = targetPath === '' ? file : path.resolve(path.dirname(file), targetPath);
                const spanishTarget = /(^|[\\/])(es[\\/]|README\.es\.md)/.test(path.relative(ROOT, resolved));
                if (spanishWaiting && spanishTarget) continue;
                if (!fs.existsSync(resolved)) {
                    broken.push(`${rel(file)} -> ${target}`);
                    continue;
                }
                if (anchor && fs.statSync(resolved).isFile() && resolved.endsWith('.md') && !anchorsOf(resolved).has(anchor)) {
                    broken.push(`${rel(file)} -> ${target} (no such heading)`);
                }
            }
        }
        expect(broken).toEqual([]);
    });

    it('every test file named in the docs exists (except the ones the examples tell you to generate)', () => {
        const generatedByExamples = /^test\/(unit|integration|e2e)\/(DocsDemo|Task|Invoice|Product)(\.e2e)?\.test\.ts$/;
        const missing: string[] = [];
        for (const file of files) {
            for (const match of read(file).matchAll(/\b(test\/(?:unit|integration|e2e|support)\/[A-Za-z0-9_./-]+\.ts)\b/g)) {
                if (!generatedByExamples.test(match[1]) && !fs.existsSync(path.join(ROOT, match[1]))) missing.push(`${rel(file)} -> ${match[1]}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it('every npm script named in the docs exists in package.json', () => {
        const scripts = new Set(Object.keys((JSON.parse(read(path.join(ROOT, 'package.json'))) as { scripts: Record<string, string> }).scripts));
        const missing: string[] = [];
        for (const file of files) {
            for (const match of read(file).matchAll(/npm run ([a-z][a-z0-9:-]*)/g)) {
                if (!scripts.has(match[1])) missing.push(`${rel(file)} -> npm run ${match[1]}`);
            }
        }
        expect(missing).toEqual([]);
    });
});

describe('Documentation: generic and open', () => {
    const FORBIDDEN: Array<[string, RegExp]> = [
        ['a machine path', /\b[A-Z]:\\(?!\\)|C:\/Users\//],
        ['a work note', /Tenshi-trabajo|estado-[A-Za-z0-9]+\.md|brief-[A-Za-z0-9]+\.md/],
        ['a private project', /bankai|vortex/i],
        ['a personal email', /@(gmail|hotmail|outlook|yahoo)\./i],
        ['a key', /AKIA[0-9A-Z]{12}|sk-ant-|AIza[0-9A-Za-z_-]{20}|\beyJ[A-Za-z0-9_-]{10,}/],
    ];

    it.each(documentFiles().map(file => [rel(file), file]))('%s has nothing private', (_name, file) => {
        const text = read(file);
        const found = FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([what]) => what);
        expect(found).toEqual([]);
    });
});

describe('Documentation: version', () => {
    it('the CHANGELOG announces the version of package.json', () => {
        const version = (JSON.parse(read(path.join(ROOT, 'package.json'))) as { version: string }).version;
        expect(read(path.join(ROOT, 'CHANGELOG.md'))).toContain(`## [${version}]`);
        const lock = JSON.parse(read(path.join(ROOT, 'package-lock.json'))) as { version: string };
        expect(lock.version).toBe(version);
    });
});

describe('Documentation: Spanish and English have the same shape', () => {
    const run = CHECK_SPANISH ? describe : describe.skip;

    run('docs/es mirrors docs/en', () => {
        const relative = (language: string, files: string[]) => files.map(file => path.relative(path.join(DOCS, language), file).split(path.sep).join('/')).sort();

        it('has the same files', () => {
            const english = relative('en', listFiles(path.join(DOCS, 'en'), /\.md$/));
            const spanish = relative('es', listFiles(path.join(DOCS, 'es'), /\.md$/));
            expect(spanish).toEqual(english);
            expect(fs.existsSync(path.join(ROOT, 'README.es.md'))).toBe(true);
        });

        it('has the same headings (by number) and the same code blocks in every guide', () => {
            const shape = (file: string) => {
                const text = read(file);
                return {
                    numbered: text.split(/\r?\n/).filter(line => /^## \d+\./.test(line)).map(line => line.slice(0, 5)),
                    blocks: (text.match(/^```/gm) ?? []).length,
                };
            };
            const different: string[] = [];
            for (const file of guides('en')) {
                const twin = file.replace(`${path.sep}en${path.sep}`, `${path.sep}es${path.sep}`);
                if (JSON.stringify(shape(file)) !== JSON.stringify(shape(twin))) different.push(rel(file));
            }
            expect(different).toEqual([]);
        });

        const SPANISH_HEADINGS = [
            '## Contenido',
            '## 1. Qué es y para qué sirve',
            '## 2. Un ejemplo pequeño y completo',
            '## 3. Cómo funciona por dentro',
            '## 4. Por qué se hizo así',
            '## 5. Qué protege',
            '## 6. Estudia las pruebas',
            '## 7. Para entrevistas',
            '## 8. Pruébalo tú',
        ];

        it.each(guides('es').map(file => [rel(file), file]))('%s has the Spanish template headings, the modules line and the footer', (_name, file) => {
            const text = read(file);
            const lines = text.split(/\r?\n/);
            expect(lines.filter(line => /^## /.test(line)).map(line => line.trim())).toEqual(SPANISH_HEADINGS);
            expect(lines[0]).toMatch(/^# \S/);
            const english = lines.find(line => line.startsWith('> **Módulos cubiertos:**')) ?? '';
            const original = read(file.replace(`${path.sep}es${path.sep}`, `${path.sep}en${path.sep}`)).split(/\r?\n/).find(line => line.startsWith('> **Modules covered:**')) ?? '';
            expect([...english.matchAll(/`([a-z_]+)`/g)].map(m => m[1])).toEqual([...original.matchAll(/`([a-z_]+)`/g)].map(m => m[1]));
            expect(text).toMatch(/^> English: \[/m);
            const last = lines.filter(line => line.trim() !== '').pop() ?? '';
            expect(last).toMatch(/^\*\*Anterior:\*\* \[.+\]\(.+\) · \*\*Siguiente:\*\* \[.+\]\(.+\) · \*\*Índice:\*\* \[.+\]\(.+\)$/);
        });

        it('every Spanish file is UTF-8 without BOM and links to its English original', () => {
            const bad: string[] = [];
            for (const file of [...listFiles(path.join(DOCS, 'es'), /\.md$/), path.join(ROOT, 'README.es.md')]) {
                const bytes = fs.readFileSync(file);
                if (bytes[0] === 0xef && bytes[1] === 0xbb) bad.push(`${rel(file)} (BOM)`);
                if (!/^> English: \[/m.test(bytes.toString('utf8')) && !file.endsWith('README.es.md')) bad.push(`${rel(file)} (no English link)`);
            }
            expect(bad).toEqual([]);
        });

        it('the two READMEs link to each other', () => {
            expect(read(path.join(ROOT, 'README.md'))).toContain('README.es.md');
            expect(read(path.join(ROOT, 'README.es.md'))).toContain('README.md');
        });
    });
});
