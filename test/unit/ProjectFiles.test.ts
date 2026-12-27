import { runProjectCommand } from '../support/projectCommand';

/*
    What belongs to the project, with ITS configuration (tenshi-config.json), whatever it chose: its language, its modules, with or without
    companies, with its secrets in .env. The rest of the tests run on the configuration of the tests (test/support/testConfig.ts).
*/

describe('the files of the project', () => {
    it('its configuration has no problem that stops the start (npm run tenshi config check)', async () => {
        const { code, output } = await runProjectCommand('tenshi/cli/config.ts', ['check']);
        expect({ code, output }).toEqual({ code: 0, output: expect.any(String) });
    });

    it('its contract is the one the code makes today (run npm run contract when this fails)', async () => {
        const { code, output } = await runProjectCommand('automation/Contract.ts', ['contract', '--check']);
        expect(output.split('\n').filter(line => line.includes('out of date'))).toEqual([]);
        expect({ code, output }).toEqual({ code: 0, output: expect.stringContaining('openapi.json is up to date') });
    });

    it('its map is the one the code makes today (run npm run tenshi map when this fails)', async () => {
        const { code, output } = await runProjectCommand('automation/ProjectMap.ts', ['--check']);
        expect(output.split('\n').filter(line => line.includes('out of date'))).toEqual([]);
        expect({ code, output }).toEqual({ code: 0, output: expect.stringContaining('.tenshi/map.json is up to date') });
    });
});
