import type { Env } from "../config/env";
import { RetryableError } from "../shared/errors";
import { createServiceClient } from "./service-client";

/** Original PDFs. Paths are relative to the private `documents` bucket. */
export interface FileStorage {
  upload(path: string, file: Buffer): Promise<void>;
  download(path: string): Promise<Buffer>;
  /** Removing a file that is not there succeeds. */
  remove(path: string): Promise<void>;
  /** Lets whoever has the URL read the file, so check who is asking first. Never log it. */
  signedUrl(path: string, expiresInSeconds: number): Promise<string>;
}

export function createFileStorage(env: Env): FileStorage {
  const bucket = createServiceClient(env).storage.from("documents");
  return {
    async upload(path, file) {
      const { error } = await bucket.upload(path, file, { contentType: "application/pdf" });
      if (error) throw new Error(`storage upload failed (${error.name})`);
    },
    async download(path) {
      const { data, error } = await bucket.download(path);
      if (error) throw new RetryableError("STORAGE_UNAVAILABLE");
      return Buffer.from(await data.arrayBuffer());
    },
    async remove(path) {
      const { error } = await bucket.remove([path]);
      if (error) throw new Error(`storage remove failed (${error.name})`);
    },
    async signedUrl(path, expiresInSeconds) {
      const { data, error } = await bucket.createSignedUrl(path, expiresInSeconds);
      if (error) throw new RetryableError("STORAGE_UNAVAILABLE");
      return data.signedUrl;
    },
  };
}
