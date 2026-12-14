const { v2: cl } = require('cloudinary');
cl.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
exports.enabled = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
// Upload from memory; only secure_url + public_id are ever returned/stored.
exports.upload = (buffer, opts) => new Promise((ok, no) =>
  cl.uploader.upload_stream({ resource_type: 'image', allowed_formats: ['jpg', 'png', 'gif', 'webp'], ...opts },
    (e, r) => e ? no(e) : ok({ url: r.secure_url, id: r.public_id })).end(buffer));
exports.destroy = id => id ? cl.uploader.destroy(id).catch(() => {}) : Promise.resolve();
