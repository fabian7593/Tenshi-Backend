import ConfigManager from '@TenshiJS/config/ConfigManager';

/*
    The consents a registration must carry with the configuration of the tests (PRIVACY.REQUIRED_CONSENTS of tenshi-config.json: the
    terms and the privacy policy). A test that registers an account through POST /auth/register sends them in `consents`.
*/
export function requiredConsents(): Array<{ type: string; version: string }> {
    return ConfigManager.getInstance().getConfig().PRIVACY.REQUIRED_CONSENTS.map(item => ({ type: item.type, version: item.version }));
}
