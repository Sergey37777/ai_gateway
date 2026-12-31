import { useState } from "react";
import type { ItemRef } from "../api/projects";
import { projectOf, useProjects } from "./context";
import { ProjectSelect } from "./ProjectSelect";
import { sameItem } from "./state";

/** Проект самого материала: на записи, документе, диалоге и ответе по архиву. */
export function ProjectField({ kind, id }: ItemRef) {
  const { projects, move, failure } = useProjects();
  const [busy, setBusy] = useState(false);
  if (projects.length === 0) return null;
  const failed = failure?.items.some((item) => sameItem(item, { kind, id })) === true;
  return (
    <span className="project-field">
      <ProjectSelect
        value={projectOf(projects, kind, id)?.id ?? null}
        disabled={busy}
        onChange={(project) => {
          setBusy(true);
          void move([{ kind, id }], project).finally(() => {
            setBusy(false);
          });
        }}
      />
      {failed && (
        <span className="small install-bad" role="alert">
          {failure.message}
        </span>
      )}
    </span>
  );
}
