import fs from 'fs';
import path from 'path';
import { APP_MODULES } from '@index/appModules';

/*
    The inventory of switches (spec 130 of the web, 4.1, d2): every module of the application has its row in the
    guide "Who decides what", in English and in Spanish. A new module without its row fails here.
*/

const guide = (lang: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'docs', lang, 'WHO-DECIDES-WHAT.md'), 'utf8');

describe('the inventory of switches', () => {
    it.each(['en', 'es'])('lists every module in docs/%s/WHO-DECIDES-WHAT.md', (lang) => {
        const text = guide(lang);
        const missing = APP_MODULES.map(module => module.name).filter(name => !text.includes(`| \`MODULES.${name}\` |`));
        expect(missing).toEqual([]);
    });
});
