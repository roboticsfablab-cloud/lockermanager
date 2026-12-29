const { Readable } = require('stream');

// Loaded on first upload only: the SDK is the slowest module to load and would
// otherwise delay every cold start.
let cloudinary = null;
function sdk() {
    if (!cloudinary) {
        cloudinary = require('cloudinary').v2;
        cloudinary.config({
            cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
            api_key: process.env.CLOUDINARY_API_KEY,
            api_secret: process.env.CLOUDINARY_API_SECRET,
        });
    }
    return cloudinary;
}

function uploadToCloudinary(buffer, folder) {
    return new Promise((resolve, reject) => {
        const stream = sdk().uploader.upload_stream(
            { folder: folder ? 'locker-manager/' + folder : 'locker-manager' },
            (error, result) => { if (error) reject(error); else resolve(result); }
        );
        Readable.from(buffer).pipe(stream);
    });
}

module.exports = { uploadToCloudinary };
