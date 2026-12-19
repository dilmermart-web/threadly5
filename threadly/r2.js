// Cloudflare R2 (S3-compatible) storage for low-res video clips.
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const KEYS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL'];
let client;
const c = () => client || (client = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }
}));
exports.enabled = () => KEYS.every(k => process.env[k]);
// returns the PUBLIC url (R2_PUBLIC_URL = the bucket's r2.dev address or custom domain, where videos are played from)
exports.upload = async (buffer, key, contentType) => {
  await c().send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key, Body: buffer, ContentType: contentType,
    CacheControl: 'public, max-age=31536000, immutable' }));
  return process.env.R2_PUBLIC_URL.replace(/\/+$/, '') + '/' + key;
};
exports.destroy = key => (key && exports.enabled())
  ? c().send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key })).catch(() => {}) : Promise.resolve();
