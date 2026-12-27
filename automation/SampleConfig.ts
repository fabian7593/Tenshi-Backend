import fs from 'fs';
import path from 'path';

/*
    The configuration Tenshi ships, untouched. tenshi-config.json starts equal to it, and from then on it belongs to the project:
    it changes the language, turns modules off, empties the secrets. This copy never changes with the project, so it serves two:

      - the tests of the framework run on it (test/support/testConfig.ts), whatever the project chose;
      - npm run tenshi init takes from it the section of a module that is turned on again (its file no longer has it).

    Whoever changes tenshi-config.json in the repository of Tenshi copies it here: CI compares them (.github/scripts/ci-configs.js).
*/
export const SAMPLE_CONFIG_FILE = path.join(__dirname, 'sample', 'tenshi-config.json');

/** A new copy of the sample configuration (changing it changes nothing else). */
export function readSampleConfig(): any {
    return JSON.parse(fs.readFileSync(SAMPLE_CONFIG_FILE, 'utf8'));
}
