import ConfigManager from '@TenshiJS/config/ConfigManager';

/*
    POST /organization_member/add answers 404 unless TENANCY.MEMBERS_DIRECT_ADD is on (off by default). The e2e files that use the
    route to put people into a company turn the switch on for the whole file and put it back after, like they do with ORG_CUSTOM_ROLES.
    Call it once at the top level of the file.
*/
export function useDirectAdd(): void {
    const tenancy = ConfigManager.getInstance().getConfig().TENANCY;
    let saved = tenancy.MEMBERS_DIRECT_ADD;
    beforeAll(() => {
        saved = tenancy.MEMBERS_DIRECT_ADD;
        tenancy.MEMBERS_DIRECT_ADD = true;
    });
    afterAll(() => {
        tenancy.MEMBERS_DIRECT_ADD = saved;
    });
}
