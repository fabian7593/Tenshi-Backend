import { useProjectConfig } from './testConfig';

/*
    For the tests of the modules of a project (src/): they run with its tenshi-config.json and throwaway keys. Import it before anything
    else, because the configuration is read by the first module that needs it:

        import '../support/projectConfig';

    The tests of the framework never import it (test/unit/TestConfiguration.test.ts checks it).
*/
useProjectConfig();
