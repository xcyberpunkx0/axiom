import { z } from "zod";
import type { FileStorage } from "../repositories/file-storage";
import { RetryableError } from "../shared/errors";
import type { Logger } from "../shared/logger";

const JobData = z.object({ paths: z.array(z.string().min(1)) });

/** The handler of the clean-up queue. Throwing makes pg-boss try the job again, which is safe. */
export function createStorageCleanup({
  storage,
  logger,
}: {
  storage: Pick<FileStorage, "remove">;
  logger: Logger;
}) {
  return async (data: unknown): Promise<void> => {
    const { paths } = JobData.parse(data);
    const results = await Promise.allSettled(paths.map((path) => storage.remove(path)));
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed > 0) {
      const code = "STORAGE_UNAVAILABLE";
      logger.error({ code, files: paths.length, failed }, "storage clean-up failed");
      throw new RetryableError(code);
    }
    logger.info({ files: paths.length }, "storage files removed");
  };
}
