import { S3Storage } from '@TenshiJS/services/FileStorage/S3Storage';

/*
    The real S3Client of the AWS SDK v3 (never called: no network) built by S3Storage: a custom endpoint
    (MinIO, R2...) turns the default checksums off, because those services do not accept them; AWS keeps them.
*/

describe('S3Storage: the client it builds', () => {
    it('with a custom endpoint, the checksums are only calculated and validated where S3 requires them', async () => {
        const storage = new S3Storage({ BUCKET_NAME: 'b', REGION: 'auto', ENDPOINT: 'http://localhost:9000', FORCE_PATH_STYLE: true, ACCESS_KEY: 'fake-id', SECRET_ACCESS_KEY: 'fake-secret' });
        const config = (storage as any).client.config;
        expect(await config.requestChecksumCalculation()).toBe('WHEN_REQUIRED');
        expect(await config.responseChecksumValidation()).toBe('WHEN_REQUIRED');
        expect(config.forcePathStyle).toBe(true);
    });

    it('on AWS itself the defaults of the SDK stay', async () => {
        const storage = new S3Storage({ BUCKET_NAME: 'b', REGION: 'us-east-2', ACCESS_KEY: 'fake-id', SECRET_ACCESS_KEY: 'fake-secret' });
        expect(await (storage as any).client.config.requestChecksumCalculation()).toBe('WHEN_SUPPORTED');
    });
});
