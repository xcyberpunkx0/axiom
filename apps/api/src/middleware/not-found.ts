import type { RequestHandler } from "express";
import { AppError } from "../shared/errors";

export const notFound: RequestHandler = (_req, _res, next) => {
  next(AppError.notFound());
};
