import { v2 as cloudinary } from "cloudinary";

let configuredFor: string | null = null;

function getCloudinary() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return null;
  const fingerprint = `${cloudName}:${apiKey}`;
  if (configuredFor !== fingerprint) {
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    configuredFor = fingerprint;
  }
  return cloudinary;
}

export class CloudinaryConfigurationError extends Error {}

export function uploadEquipmentImage(buffer: Buffer, publicId: string) {
  const client = getCloudinary();
  if (!client) throw new CloudinaryConfigurationError("Cloudinary is not configured.");
  return new Promise<{ publicId: string; secureUrl: string; bytes: number; format: string }>((resolve, reject) => {
    const stream = client.uploader.upload_stream({
      resource_type: "image",
      folder: "farmwise/equipment",
      public_id: publicId,
      overwrite: false,
      unique_filename: false,
      allowed_formats: ["jpg", "jpeg", "png", "webp"],
      transformation: [{ width: 1800, height: 1800, crop: "limit", quality: "auto", fetch_format: "auto" }],
    }, (error, result) => {
      if (error || !result) return reject(error ?? new Error("Cloudinary upload failed."));
      resolve({ publicId: result.public_id, secureUrl: result.secure_url, bytes: result.bytes, format: result.format });
    });
    stream.end(buffer);
  });
}

export async function deleteEquipmentImage(publicId: string) {
  const client = getCloudinary();
  if (!client) throw new CloudinaryConfigurationError("Cloudinary is not configured.");
  return client.uploader.destroy(publicId, { resource_type: "image", invalidate: true });
}
