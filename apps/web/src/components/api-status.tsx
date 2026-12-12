"use client";

import { HealthResponse } from "@axiom/contracts";
import { useEffect, useState } from "react";
import { publicEnv } from "@/lib/public-env";

type Status = "checking" | "ok" | "down";

const LABEL: Record<Status, string> = {
  checking: "Checking API…",
  ok: "API reachable",
  down: "API unreachable",
};

const DOT: Record<Status, string> = {
  checking: "bg-muted-foreground",
  ok: "bg-success",
  down: "bg-destructive",
};

export function ApiStatus() {
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    let active = true;

    fetch(new URL("/health", publicEnv.NEXT_PUBLIC_API_URL), { signal: controller.signal })
      .then(async (res) => {
        HealthResponse.parse(await res.json());
        if (active) setStatus("ok");
      })
      .catch(() => {
        if (active) setStatus("down");
      })
      .finally(() => clearTimeout(timeout));

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  return (
    <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
      <span aria-hidden className={`size-2 rounded-full ${DOT[status]}`} />
      {LABEL[status]}
    </p>
  );
}
