
import JWTObject  from 'tenshi/objects/JWTObject';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import ConfigManager  from "tenshi/config/ConfigManager";
import { ConstMessages } from 'tenshi/consts/Const';

/** Only HMAC-SHA256: a token signed with another algorithm (or "none") is never accepted. */
const ALGORITHM: jwt.Algorithm = 'HS256';

/** Expiry used when the configuration leaves a token without one: no token lives forever. */
export const DEFAULT_REGISTER_TOKEN_EXPIRE = '1d';
export const DEFAULT_FORGOT_TOKEN_EXPIRE = '900s';

/**
 * Only the claims of a JWTObject (never the iat/exp of a token it was read from). The role signed is
 * always the role of the platform (platform_role when the object is the identity of a
 * multi-tenant request, whose role is the effective one).
 */
function claimsOf(source: JWTObject): JWTObject {
    const claims: JWTObject = { id: source.id, email: source.email, role: source.platform_role ?? source.role };
    if (source.user_name !== undefined && source.user_name !== null && source.user_name !== '') {
        claims.user_name = source.user_name;
    }
    if (typeof source.sid === 'string' && source.sid !== '') {
        claims.sid = source.sid;
    }
    // The active organization and the role there
    if (typeof source.org === 'string' && source.org !== '' && typeof source.org_role === 'string' && source.org_role !== '') {
        claims.org = source.org;
        claims.org_role = source.org_role;
        // A support visit keeps its claim in every token it makes (the refresh included)
        const sup = source.sup;
        if (sup && (sup.m === 'read' || sup.m === 'write') && typeof sup.v === 'string' && sup.v !== '' && typeof sup.u === 'number') {
            claims.sup = { m: sup.m, v: sup.v, u: sup.u };
        }
    }
    return claims;
}

class JWTService {
    private static instance: JWTService;
    private constructor() {}

    public static getInstance(): JWTService {
        if (!JWTService.instance) {
            if (ConfigManager.getInstance().getConfig().SERVER.IS_DEBUGGING) {
                console.log(ConstMessages.INIT_JWT);
            }
            JWTService.instance = new JWTService();
        }
        return JWTService.instance;
    }

    private generateTokenWithConfig(payload: object, secretKey: string, expiresIn: string): string {
        return jwt.sign(payload, secretKey, { algorithm: ALGORITHM, expiresIn: expiresIn as any });
    }

    /**
     * @param maxAge - also refuse tokens older than this ("1d", "900s"), even when they were
     *                 signed without an expiry by older versions
     */
    private verifyWith(token: string, secretKey: string, maxAge?: string | null): any | null {
        if (typeof token !== 'string' || token === '') {
            return null;
        }
        try {
            const options: jwt.VerifyOptions = { algorithms: [ALGORITHM] };
            if (maxAge) {
                options.maxAge = maxAge;
            }
            return jwt.verify(token, secretKey, options);
        } catch (error) {
            return null;
        }
    }

    public generateToken(JWTObject: JWTObject): string {
        const config = ConfigManager.getInstance().getConfig();
        return this.generateTokenWithConfig(claimsOf(JWTObject), config.JWT.MAIN_TOKEN.SECRET_KEY, config.JWT.MAIN_TOKEN.EXPIRE ?? '1h');
    }

    /** A refresh token. It carries a random id (jti) so two tokens made in the same second are never equal (rotation). */
    public generateRefreshToken(JWTObject: JWTObject): string {
        const config = ConfigManager.getInstance().getConfig();
        return jwt.sign(claimsOf(JWTObject), config.JWT.REFRESH_TOKEN.SECRET_KEY,
            { algorithm: ALGORITHM, expiresIn: (config.JWT.REFRESH_TOKEN.EXPIRE ?? '1d') as any, jwtid: randomUUID() });
    }

    public generateForgotPasswordToken(email: string): string {
        const config = ConfigManager.getInstance().getConfig();
        return this.generateTokenWithConfig({ email }, config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY,
                                            config.JWT.FORGOT_PASS_TOKEN.EXPIRE ?? DEFAULT_FORGOT_TOKEN_EXPIRE);
    }

    /**
     * The token of the email that tells a person an administrator created an account for them. It opens the same page as "forgot password"
     * (same secret, one use), but nobody asked for it at that moment: it lasts what the confirmation of a new account does
     * (JWT.REGISTER_TOKEN.EXPIRE), never the few minutes of a reset.
     */
    public generateFirstPasswordToken(email: string): string {
        const config = ConfigManager.getInstance().getConfig();
        return this.generateTokenWithConfig({ email }, config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY,
                                            config.JWT.REGISTER_TOKEN.EXPIRE ?? DEFAULT_REGISTER_TOKEN_EXPIRE);
    }

    /**
     * Token of the activation / recover-user links. It expires (JWT.REGISTER_TOKEN.EXPIRE,
     * 1 day when the configuration has none): before, the link was valid forever.
     */
    public generateRegisterToken(JWTObject: JWTObject): string {
        const config = ConfigManager.getInstance().getConfig();
        return this.generateTokenWithConfig(claimsOf(JWTObject), config.JWT.REGISTER_TOKEN.SECRET_KEY,
                                            config.JWT.REGISTER_TOKEN.EXPIRE ?? DEFAULT_REGISTER_TOKEN_EXPIRE);
    }

    public verifyAccessToken(token: string): JWTObject | null {
        return this.verifyWith(token, ConfigManager.getInstance().getConfig().JWT.MAIN_TOKEN.SECRET_KEY);
    }

    public verifyRefreshToken(token: string): JWTObject | null {
        return this.verifyWith(token, ConfigManager.getInstance().getConfig().JWT.REFRESH_TOKEN.SECRET_KEY);
    }

    public verifyRegisterToken(token: string): JWTObject | null {
        const config = ConfigManager.getInstance().getConfig();
        return this.verifyWith(token, config.JWT.REGISTER_TOKEN.SECRET_KEY,
                               config.JWT.REGISTER_TOKEN.EXPIRE ?? DEFAULT_REGISTER_TOKEN_EXPIRE);
    }

    public verifyForgotPasswordToken(token: string): { email: string } | null {
        const config = ConfigManager.getInstance().getConfig();
        return this.verifyWith(token, config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY,
                               config.JWT.FORGOT_PASS_TOKEN.EXPIRE ?? DEFAULT_FORGOT_TOKEN_EXPIRE);
    }
}

export default JWTService.getInstance();
