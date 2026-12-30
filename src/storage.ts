import {
  CreateBucketCommand, GetObjectCommand, HeadBucketCommand,
  HeadObjectCommand, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./config.js";

function client(endpoint: string) {
  return new S3Client({
    endpoint,
    region: "us-east-1",
    forcePathStyle: true, // URLs look like host/bucket/key
    credentials: { accessKeyId: config.s3AccessKey, secretAccessKey: config.s3SecretKey },
    // Without this the SDK adds a checksum of an empty body to presigned URLs.
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
}

const internal = client(config.s3InternalUrl);
// Used ONLY to sign URLs: the signature includes the host name the browser will call.
const publicSigner = client(config.s3PublicUrl);

export async function ensureBucket(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await internal.send(new HeadBucketCommand({ Bucket: config.bucket }));
      return;
    } catch {
      try {
        await internal.send(new CreateBucketCommand({ Bucket: config.bucket }));
        return;
      } catch (err) {
        if (attempt >= 30) throw err; // storage can take a few seconds to start
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
}

// A temporary (5 minute) URL that allows one thing: PUT to this one key.
export function presignUpload(key: string): Promise<string> {
  return getSignedUrl(publicSigner, new PutObjectCommand({ Bucket: config.bucket, Key: key }), {
    expiresIn: 300,
  });
}

// Returns the file size, or null if the file was never uploaded.
export async function fileSize(key: string): Promise<number | null> {
  try {
    const head = await internal.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    return head.ContentLength ?? 0;
  } catch (err: any) {
    if (err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

export async function readFile(key: string): Promise<string> {
  const res = await internal.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
  return res.Body!.transformToString("utf-8");
}
