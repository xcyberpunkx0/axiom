import type { WorkspaceRevisionResponse } from "@axiom/contracts";
import { Router } from "express";
import type { Env } from "../config/env";
import { createUserClient, type TokenVerifier } from "../infrastructure/supabase";
import { getAuth, requireAuth } from "../middleware/auth";
import { getWorkspaceRevision } from "../repositories/workspace-repository";

export function workspaceRouter({ env, verifyToken }: { env: Env; verifyToken: TokenVerifier }) {
  const router = Router();

  router.get("/workspace/revision", requireAuth(verifyToken), async (req, res) => {
    const { userId, accessToken } = getAuth(req);
    const revision = await getWorkspaceRevision(createUserClient(env, accessToken), userId);
    res.json({ revision } satisfies WorkspaceRevisionResponse);
  });

  return router;
}
