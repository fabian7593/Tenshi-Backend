/*
    The device facts read from a request (user agent, platform...).
*/
interface DeviceInfo {
    userAgent: string | null;
    platform: string | null;
    environment: string | null;
    language: string | null;
    screenResolution: string | null;
}

export default DeviceInfo;