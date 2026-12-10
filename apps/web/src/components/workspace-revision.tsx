"use client";

import { WorkspaceRevisionResponse } from "@axiom/contracts";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import { ApiError } from "@/lib/api-response";

// Proves the browser → API → RLS path end to end; replaced by the document list in Phase 3.
export function WorkspaceRevision() {
  const [text, setText] = useState("Loading workspace…");

  useEffect(() => {
    let active = true;
    apiFetch("/api/v1/workspace/revision", WorkspaceRevisionResponse)
      .then(({ revision }) => active && setText(`Workspace revision: ${revision}`))
      .catch((err: unknown) => {
        if (!active) return;
        setText(
          err instanceof ApiError ? `${err.message} (${err.code})` : "Could not reach the API",
        );
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <p role="status" className="text-sm text-zinc-600">
      {text}
    </p>
  );
}
