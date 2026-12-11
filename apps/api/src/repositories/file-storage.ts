import type { Env } from "../config/env";
import { createServiceClient } from "./service-client";

/** Original PDFs. Paths are relative to the private `documents` bucket. */
export interface FileStorage {
  upload(path: string, file: Buffer): Promise<void>;
  /** Removing a file that is not there succeeds. */
  remove(path: string): Promise<void>;
}

export function createFileStorage(env: Env): FileStorage {
  const bucket = createServiceClient(env).storage.from("documents");
  return {
    async upload(path, file) {
      const { error } = await bucket.upload(path, file, { contentType: "application/pdf" });
      if (error) throw new Error(`storage upload failed (${error.name})`);
    },
    async remove(path) {
      const { error } = await bucket.remove([path]);
      if (error) throw new Error(`storage remove failed (${error.name})`);
    },
  };
}
