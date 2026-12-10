/*
    npm run email:preview -- --out=./.tenshi/email-preview   (the same as npm run tenshi email preview)

    preview   writes every email of the catalog with sample data, in every language, light and dark, in a folder, with an
              index.html that lists them, and the notices of the system. No database and no network.

      --out=<folder>      where to write (default ./.tenshi/email-preview)
      --lang=<en,ja>      only these languages (en, es, pt-BR, zh-CN, ja; default: all of them)
*/
import '../aliases';
import path from 'path';
import { writeEmailPreview } from '@TenshiJS/services/EmailServices/EmailPreview';

const args = process.argv.slice(2);
// npm keeps the flags it knows for itself and hands them over as npm_config_<name>
const option = (name: string): string | undefined => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
    ?? (process.env[`npm_config_${name}`] && process.env[`npm_config_${name}`] !== 'true' ? process.env[`npm_config_${name}`] : undefined);

if (args[0] !== 'preview') {
    console.log('Usage: npm run tenshi email preview -- [--out=<folder>] [--lang=en,ja]');
    process.exit(1);
}
const result = writeEmailPreview({
    outDir: path.resolve(option('out') ?? './.tenshi/email-preview'),
    languages: option('lang')?.split(',').map(code => code.trim()).filter(code => code !== ''),
});
console.log(`${result.emails} emails and ${result.notices} billing notices in ${result.languages.join(', ')} (light and dark): ${result.files.length} files in ${result.outDir}`);
console.log('Open index.html in a browser.');
